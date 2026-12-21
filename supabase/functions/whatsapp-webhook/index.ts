// Meta's WhatsApp webhook (migration 082).
//
// GET   Meta checks the callback URL once, with the verify token we chose.
// POST  Delivery receipts for the notifications we sent, and messages people
//       send to the number:
//         STOP  turns WhatsApp updates off for every account with that phone
//         START turns them back on
//         anything else gets a one-line pointer to the care team, unless
//         WHATSAPP_AUTO_REPLY is "off" (set that if staff answer this number
//         in the WhatsApp Business app too)
// Every POST must carry Meta's X-Hub-Signature-256, signed with the app secret.
//
// Deploy with JWT verification off (Meta can't send a Supabase token):
//   supabase functions deploy whatsapp-webhook --no-verify-jwt
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

const VERIFY_TOKEN = Deno.env.get("WHATSAPP_VERIFY_TOKEN") ?? "";
const APP_SECRET = Deno.env.get("WHATSAPP_APP_SECRET") ?? "";
const WHATSAPP_TOKEN = Deno.env.get("WHATSAPP_TOKEN") ?? "";
const WHATSAPP_PHONE_NUMBER_ID = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") ?? "";
const WHATSAPP_API_VERSION = Deno.env.get("WHATSAPP_API_VERSION") ?? "v23.0";
const AUTO_REPLY = (Deno.env.get("WHATSAPP_AUTO_REPLY") ?? "on") !== "off";
const CARE_TEAM_URL = Deno.env.get("SUPPORT_WHATSAPP_URL") ?? "https://wa.me/2347063216791";

const STOP_WORDS = new Set(["stop", "unsubscribe", "stop all", "cancel", "opt out", "optout"]);
const START_WORDS = new Set(["start", "subscribe", "unstop", "opt in", "optin"]);

// Later receipts never move a message backwards (read, then a late "delivered")
const RANK: Record<string, number> = { accepted: 0, sent: 1, delivered: 2, read: 3, failed: 4 };

async function validSignature(raw: string, header: string | null): Promise<boolean> {
  if (!APP_SECRET || !header?.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(APP_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw)));
  const expected = Array.from(sig, b => b.toString(16).padStart(2, "0")).join("");
  const given = header.slice(7).toLowerCase();
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

// Free-form text is allowed (and free) for 24 hours after the person messages us
async function reply(to: string, text: string) {
  if (!WHATSAPP_TOKEN || !WHATSAPP_PHONE_NUMBER_ID) return;
  await fetch(`https://graph.facebook.com/${WHATSAPP_API_VERSION}/${WHATSAPP_PHONE_NUMBER_ID}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${WHATSAPP_TOKEN}` },
    body: JSON.stringify({ messaging_product: "whatsapp", to, type: "text", text: { body: text, preview_url: false } }),
  }).catch(() => null);
}

async function onStatus(s: any) {
  const id = String(s?.id ?? "");
  const status = String(s?.status ?? "");
  if (!id || !(status in RANK)) return;
  const { data: row } = await supabase.from("notifications").select("id, whatsapp_status")
    .eq("whatsapp_message_id", id).maybeSingle();
  if (!row) return;
  const current = String(row.whatsapp_status ?? "accepted").split("_")[0];
  if ((RANK[current] ?? 0) >= RANK[status] && status !== "failed") return;
  const code = status === "failed" ? s?.errors?.[0]?.code : null;
  await supabase.from("notifications").update({ whatsapp_status: code ? `failed_${code}` : status }).eq("id", row.id);
}

async function onMessage(m: any) {
  const from = String(m?.from ?? "");
  if (!from) return;
  const text = String(m?.text?.body ?? m?.button?.text ?? m?.interactive?.button_reply?.title ?? "").trim().toLowerCase();

  if (STOP_WORDS.has(text)) {
    await supabase.rpc("whatsapp_set_by_phone", { p_digits: from, p_on: false });
    await reply(from, "You won't get StreetdocMD updates on WhatsApp any more. You'll still get them by email and in the app. Reply START to turn them back on.");
    return;
  }
  if (START_WORDS.has(text)) {
    const { data: n } = await supabase.rpc("whatsapp_set_by_phone", { p_digits: from, p_on: true });
    await reply(from, n
      ? "WhatsApp updates are on. Reply STOP at any time to turn them off."
      : "We couldn't find a StreetdocMD account with this phone number. Turn on WhatsApp updates from Notifications in the app.");
    return;
  }
  if (AUTO_REPLY && m?.type !== "reaction") {
    await reply(from, `This number only sends StreetdocMD updates. To talk to our care team, message us here: ${CARE_TEAM_URL}\nIn an emergency, call 112.`);
  }
}

Deno.serve(async (req) => {
  const url = new URL(req.url);

  if (req.method === "GET") {
    const ok = VERIFY_TOKEN && url.searchParams.get("hub.mode") === "subscribe" && url.searchParams.get("hub.verify_token") === VERIFY_TOKEN;
    return ok ? new Response(url.searchParams.get("hub.challenge") ?? "", { status: 200 }) : new Response("Forbidden", { status: 403 });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const raw = await req.text();
  if (!(await validSignature(raw, req.headers.get("x-hub-signature-256")))) return new Response("Invalid signature", { status: 401 });

  const body = (() => { try { return JSON.parse(raw); } catch { return null; } })();
  for (const entry of body?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      const value = change?.value ?? {};
      for (const s of value.statuses ?? []) await onStatus(s).catch(e => console.error("status", e));
      for (const m of value.messages ?? []) await onMessage(m).catch(e => console.error("message", e));
    }
  }
  // Always 200, or Meta keeps retrying the same events
  return new Response("OK", { status: 200 });
});
