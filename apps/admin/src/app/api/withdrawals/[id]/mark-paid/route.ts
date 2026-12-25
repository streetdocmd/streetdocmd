import { NextRequest, NextResponse } from "next/server";
import { createAdminSupabase } from "@/lib/supabase-server";
import { requireAdminApi } from "@/lib/admin-auth";

/**
 * Records that an admin paid a pending withdrawal by hand, outside Paystack
 * (migration 087). Only a pending one: a payout already with Paystack can't
 * be marked, so a provider is never paid twice.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireAdminApi();
  if ("response" in auth) return auth.response;

  const body = await req.json().catch(() => ({}));
  const reference = typeof body?.reference === "string" ? body.reference.trim().slice(0, 120) || null : null;

  const { data, error } = await createAdminSupabase()
    .from("withdrawals")
    .update({
      status: "processed",
      processed_at: new Date().toISOString(),
      processed_by: auth.user.id,
      paid_manually: true,
      manual_reference: reference,
      failure_reason: null,
    })
    .eq("id", params.id)
    .eq("status", "pending")
    .select("id");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data?.length) {
    return NextResponse.json({ error: "This payout is no longer pending. It may already have been sent through Paystack." }, { status: 409 });
  }
  return NextResponse.json({ ok: true });
}
