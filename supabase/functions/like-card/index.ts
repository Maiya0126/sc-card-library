// Supabase Edge Function: like-card
// 点赞：按设备幂等（每设备每卡一次），再次请求取消点赞（toggle）
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return new Response("method not allowed", { status: 405, headers: CORS });

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY);
  let body: { cardId?: string; deviceId?: string };
  try { body = await req.json(); } catch {
    return jsonResp({ error: "bad json" }, 400, CORS);
  }
  const cardId = String(body.cardId ?? "").slice(0, 64);
  const deviceId = String(body.deviceId ?? "").slice(0, 64);
  if (!cardId || !deviceId) return jsonResp({ error: "invalid payload" }, 400, CORS);

  const { data: card } = await supabase.from("share_cards").select("id").eq("id", cardId).maybeSingle();
  if (!card) return jsonResp({ error: "card not found" }, 404, CORS);

  const { data: existing } = await supabase.from("card_likes")
    .select("card_id").eq("card_id", cardId).eq("device_id", deviceId).maybeSingle();

  if (existing) {
    await supabase.from("card_likes").delete().eq("card_id", cardId).eq("device_id", deviceId);
  } else {
    await supabase.from("card_likes").insert({ card_id: cardId, device_id: deviceId });
  }
  const { count } = await supabase.from("card_likes")
    .select("card_id", { count: "exact", head: true })
    .eq("card_id", cardId);
  return jsonResp({ ok: true, liked: !existing, likes: count ?? 0 }, 200, CORS);
});

function jsonResp(obj: any, status: number, cors: Record<string, string>) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}
