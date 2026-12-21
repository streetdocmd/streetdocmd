import { NextRequest, NextResponse } from "next/server";
import { createAdminSupabase } from "@/lib/supabase-server";
import { requireAdminApi } from "@/lib/admin-auth";

/** Turns automatic payouts on or off (migration 086). */
export async function POST(req: NextRequest) {
  const auth = await requireAdminApi();
  if ("response" in auth) return auth.response;

  const body = await req.json().catch(() => ({}));
  if (typeof body?.enabled !== "boolean") return NextResponse.json({ error: "Say on or off." }, { status: 400 });

  const { error } = await createAdminSupabase().from("payout_config").upsert([
    { key: "auto_payouts_enabled", value: body.enabled ? "true" : "false" },
    // Turning it back on clears the reason it was switched off
    ...(body.enabled ? [{ key: "paused_reason", value: null }] : []),
  ]);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
