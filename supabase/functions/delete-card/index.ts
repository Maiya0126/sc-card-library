// Supabase Edge Function: delete-card
// 下架分享卡：校验设备归属 → 删库（card_likes 级联）→ best-effort 删 GitHub 文件 → 触发重建索引
// 注意：下架不退还上传额度（card_devices.uploaded 终身累计不回退）
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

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

// best-effort 删除图床文件；GitHub 上不存在时静默跳过
async function deleteGitHub(path: string): Promise<void> {
  try {
    const url = `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/contents/${path}?ref=${GH_BRANCH}`;
    const get = await fetch(url, {
      headers: { "Authorization": `Bearer ${GH_TOKEN}`, "Accept": "application/vnd.github+json" },
    });
    if (!get.ok) return;
    const { sha } = await get.json();
    if (!sha) return;
    await fetch(url, {
      method: "DELETE",
      headers: { "Authorization": `Bearer ${GH_TOKEN}`, "Accept": "application/vnd.github+json" },
      body: JSON.stringify({ message: `remove card file: ${path}`, sha, branch: GH_BRANCH }),
    });
  } catch (_) {
    // 删除文件失败不阻断下架：文件孤儿可由下次覆盖同名 id 修复，也可人工清理
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") {
    return new Response("method not allowed", { status: 405, headers: CORS });
  }

  let body: any;
  try { body = await req.json(); } catch {
    return jsonResp({ error: "bad json" }, 400);
  }
  const deviceId = String(body.deviceId ?? "").slice(0, 64);
  const title = String(body.title ?? "").trim().slice(0, 20);
  if (!deviceId || !title) return jsonResp({ error: "invalid payload" }, 400);

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY);

  // 只能下架自己设备上传的同名卡
  const { data: card } = await supabase.from("share_cards")
    .select("id").eq("device_id", deviceId).eq("title", title).maybeSingle();
  if (!card) return jsonResp({ error: "not found" }, 404);

  const { error: dbErr } = await supabase.from("share_cards").delete().eq("id", card.id);
  if (dbErr) return jsonResp({ error: "db delete failed", detail: dbErr.message }, 500);

  await deleteGitHub(`cards/${card.id}.json`);
  await deleteGitHub(`cards/${card.id}.png`);

  // 触发图床仓库重建 index
  await fetch(`https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/dispatches`, {
    method: "POST",
    headers: { "Authorization": `Bearer ${GH_TOKEN}`, "Accept": "application/vnd.github+json" },
    body: JSON.stringify({ event_type: "rebuild-index" }),
  });

  return jsonResp({ ok: true, id: card.id }, 200);
});

function jsonResp(obj: any, status: number) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}
