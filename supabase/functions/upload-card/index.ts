// Supabase Edge Function: upload-card
// 上传分享自定义卡：校验 + 计算签名 + 写 GitHub 图床 + 入库
// 环境变量：CARD_SHARE_SALT / GITHUB_TOKEN / GITHUB_OWNER / GITHUB_REPO / GITHUB_BRANCH
// CORS：允许任意来源 POST
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SALT = Deno.env.get("CARD_SHARE_SALT")!;
const GH_OWNER = Deno.env.get("GITHUB_OWNER")!;
const GH_REPO = Deno.env.get("GITHUB_REPO")!;
const GH_BRANCH = Deno.env.get("GITHUB_BRANCH") ?? "main";
const GH_TOKEN = Deno.env.get("GITHUB_TOKEN")!;
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// btoa() 只支持 latin1，标题含中文会抛 InvalidCharacterError
const enc = new TextEncoder();
function toB64Utf8(s: string): string {
  const bytes = enc.encode(s);
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

async function sha256(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// 卡面元数据的签名口径必须与模组端 CardShareConfig.ComputeSign 完全一致
async function computeSign(payload: any): Promise<string> {
  const n = (v: number) => String(Math.round(v * 10000) / 10000);
  return await sha256(
    [payload.id, payload.title, String(payload.tier), payload.effectKey,
     n(payload.zoom), n(payload.offsetX), n(payload.offsetY), SALT].join("|")
  );
}

async function putGitHub(path: string, contentB64: string, message: string, sha?: string): Promise<Response> {
  const url = `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/contents/${path}`;
  const payload: any = { message, content: contentB64, branch: GH_BRANCH };
  if (sha) payload.sha = sha; // 覆盖已存在文件时 GitHub 要求提供旧文件 sha
  const result = await fetch(url, {
    method: "PUT",
    headers: {
      "Authorization": `Bearer ${GH_TOKEN}`,
      "Accept": "application/vnd.github+json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  return result;
}

// 取 GitHub 图床文件 sha（覆盖更新用）；文件不存在返回 null
async function getSha(path: string): Promise<string | null> {
  const result = await fetch(`https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/contents/${path}?ref=${GH_BRANCH}`, {
    headers: { "Authorization": `Bearer ${GH_TOKEN}`, "Accept": "application/vnd.github+json" },
  });
  if (!result.ok) return null;
  const data = await result.json();
  return data.sha ?? null;
}

// ---------- 额度规则 ----------
// 初始 3 张；名下在架分享卡每积 3 个赞 +1 张；上限 10 张。
// 只有新卡首次上传占用额度；覆盖更新不占用；删除（下架）不退还额度。
const QUOTA_BASE = 3;
const QUOTA_CAP = 10;
const LIKES_PER_SLOT = 3;

// 额度 = f(该设备名下在架卡的赞数总和, 终身上传数)
async function quotaFor(supabase: any, deviceId: string) {
  const { data: dev } = await supabase.from("card_devices").select("uploaded").eq("device_id", deviceId).maybeSingle();
  const { data: mine } = await supabase.from("share_cards").select("likes").eq("device_id", deviceId);
  const likes = (mine ?? []).reduce((s: number, r: any) => s + (r.likes ?? 0), 0);
  const quota = Math.min(QUOTA_BASE + Math.floor(likes / LIKES_PER_SLOT), QUOTA_CAP);
  return { uploaded: dev?.uploaded ?? 0, likes, quota };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  // GET ?deviceId=xxx：查询该设备当前分享额度（模组分享弹窗顶部展示）
  if (req.method === "GET") {
    const url = new URL(req.url);
    const deviceId = String(url.searchParams.get("deviceId") ?? "").slice(0, 64);
    if (!deviceId) return jsonResp({ error: "invalid payload" }, 400);
    const supabase = createClient(SUPABASE_URL, SERVICE_KEY);
    const q = await quotaFor(supabase, deviceId);
    return jsonResp({ ok: true, ...q, remaining: Math.max(0, q.quota - q.uploaded) }, 200);
  }

  if (req.method !== "POST") {
    return new Response("method not allowed", { status: 405, headers: CORS });
  }

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY);
  let body: any;
  try { body = await req.json(); } catch {
    return new Response("bad json", { status: 400, headers: CORS });
  }

  const title: string = String(body.title ?? "").trim().slice(0, 20);
  const tier = Math.floor(Number(body.tier));
  const effectKey: string = String(body.effectKey ?? "");
  const deviceId: string = String(body.deviceId ?? "").slice(0, 64);
  const zoom = Number(body.zoom ?? 1);
  const offsetX = Number(body.offsetX ?? 0);
  const offsetY = Number(body.offsetY ?? 0);
  const author: string = String(body.author ?? "").trim().slice(0, 24);
  const imageB64: string = String(body.imageBase64 ?? "");
  const rawTags: any = body.tags;

  // ---------- 基础校验 ----------
  const EFFECTS = ["Speed", "Fierce", "Industrious", "Social", "Strong", "ColdResist", "HeatResist"];
  if (!title || tier < 1 || tier > 5 || !EFFECTS.includes(effectKey) || !deviceId || !imageB64) {
    return jsonResp({ error: "invalid payload" }, 400);
  }

  // ---------- 标签白名单校验（最多 3 个，去重，白名单外丢弃） ----------
  const TAG_WHITELIST = ["战斗", "工作", "生活", "趣味", "机械", "异象", "其他"];
  let tags: string[] = [];
  if (Array.isArray(rawTags)) {
    tags = rawTags.map((t: any) => String(t ?? "").trim())
      .filter((t: string) => TAG_WHITELIST.includes(t));
  } else if (typeof rawTags === "string" && rawTags.trim()) {
    tags = rawTags.split(",").map((t) => t.trim()).filter((t) => TAG_WHITELIST.includes(t));
  }
  tags = [...new Set(tags)].slice(0, 3).sort();
  const tagsText = tags.join(",");
  // PNG 大小上限 5MB（base64 后约 6.7MB）
  if (imageB64.length > 6_700_000) {
    return jsonResp({ error: "image too large" }, 413);
  }

  // ---------- 限频与设备封禁（覆盖更新不受限） ----------
  const { data: dev } = await supabase.from("card_devices").select("banned, uploaded").eq("device_id", deviceId).maybeSingle();
  if (dev?.banned) return jsonResp({ error: "device banned" }, 403);

  // 同一设备上传同名标题视为覆盖更新：沿用原行（保留 id/likes/downloads/created_at），
  // 不新增额度、不受每小时限频；删除分享同样不退还额度（uploaded 为终身累计）。
  const { data: existing } = await supabase.from("share_cards")
    .select("id").eq("device_id", deviceId).eq("title", title).maybeSingle();
  const isUpdate = !!existing;

  if (!isUpdate) {
    // 额度校验：终身上传数（删除不退还）不允许超过当前额度
    const q = await quotaFor(supabase, deviceId);
    if (q.uploaded + 1 > q.quota) {
      return jsonResp({ error: "quota full", ...q, remaining: 0 }, 429);
    }
    // 限频：每小时最多 3 张新卡
    const hourAgo = new Date(Date.now() - 3600_000).toISOString();
    const { count } = await supabase.from("share_cards")
      .select("id", { count: "exact", head: true })
      .eq("device_id", deviceId).gte("created_at", hourAgo);
    if ((count ?? 0) >= 3) return jsonResp({ error: "rate limited (3/hour)" }, 429);
  }

  // ---------- 注册/更新设备（新卡才累计终身上传数，供额度系统使用） ----------
  if (!isUpdate) {
    await supabase.from("card_devices").upsert(
      { device_id: deviceId, name: author, uploaded: (dev?.uploaded ?? 0) + 1 },
      { onConflict: "device_id", ignoreDuplicates: false }
    );
  } else {
    await supabase.from("card_devices").upsert(
      { device_id: deviceId, name: author },
      { onConflict: "device_id", ignoreDuplicates: false }
    );
  }

  // ---------- 确定 id（覆盖沿用原 id）、签名、写 GitHub ----------
  const id: string = existing ? existing.id : crypto.randomUUID().replace(/-/g, "");
  const payload = { id, title, tier, effectKey, zoom, offsetX, offsetY };
  const sign = await computeSign(payload);

  const shaMeta = isUpdate ? await getSha(`cards/${id}.json`) : undefined;
  const shaImg = isUpdate ? await getSha(`cards/${id}.png`) : undefined;

  const metaJson = JSON.stringify(payload, null, 2);
  const putMeta = await putGitHub(`cards/${id}.json`, toB64Utf8(metaJson), `card: ${title} (${id})`, shaMeta ?? undefined);
  if (!putMeta.ok) return jsonResp({ error: "github meta failed", detail: await putMeta.text() }, 500);
  const putImg = await putGitHub(`cards/${id}.png`, imageB64, `card image: ${title} (${id})`, shaImg ?? undefined);
  if (!putImg.ok) return jsonResp({ error: "github image failed", detail: await putImg.text() }, 500);

  // ---------- 入库 ----------
  if (isUpdate) {
    const { error: dbErr } = await supabase.from("share_cards").update({
      tier, effect_key: effectKey, zoom, offset_x: offsetX, offset_y: offsetY,
      sign, author, tags: tagsText,
    }).eq("id", id);
    if (dbErr) return jsonResp({ error: "db update failed", detail: dbErr.message }, 500);
  } else {
    const { error: dbErr } = await supabase.from("share_cards").insert({
      id, title, tier, effect_key: effectKey, zoom,
      offset_x: offsetX, offset_y: offsetY, sign, author, tags: tagsText, device_id: deviceId,
    });
    if (dbErr) return jsonResp({ error: "db insert failed", detail: dbErr.message }, 500);
  }

  // 触发图床仓库重建 index.yml 工作流（repository_dispatch）
  await fetch(`https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/dispatches`, {
    method: "POST",
    headers: { "Authorization": `Bearer ${GH_TOKEN}`, "Accept": "application/vnd.github+json" },
    body: JSON.stringify({ event_type: "rebuild-index" }),
  });

  return jsonResp({ ok: true, id, sign }, 200);
});

function jsonResp(obj: any, status: number) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}
