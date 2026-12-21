import { NextRequest, NextResponse } from "next/server";
import { createAdminSupabase } from "@/lib/supabase-server";
import { requireAdminApi } from "@/lib/admin-auth";

/**
 * Closes a payment we couldn't apply (migration 085):
 *   refunded  the admin refunded it from Paystack
 *   resolved  no refund needed (e.g. it was the original payment after all)
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireAdminApi();
  if ("response" in auth) return auth.response;

  const body = await req.json().catch(() => ({}));
  const status = body?.status;
  if (status !== "refunded" && status !== "resolved") {
    return NextResponse.json({ error: "Choose refunded or resolved." }, { status: 400 });
  }
  const note = typeof body?.note === "string" ? body.note.trim().slice(0, 500) || null : null;

  const { data, error } = await createAdminSupabase()
    .from("payment_exceptions")
    .update({ status, note, resolved_at: new Date().toISOString(), resolved_by: auth.user.id })
    .eq("id", params.id)
    .eq("status", "refund_due")
    .select("id");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data?.length) return NextResponse.json({ error: "Already dealt with." }, { status: 409 });
  return NextResponse.json({ ok: true });
}
