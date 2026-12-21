import { NextRequest, NextResponse } from "next/server";
import { createAdminSupabase } from "@/lib/supabase-server";
import { requireAdminApi } from "@/lib/admin-auth";
import { sendWithdrawal } from "@/lib/payouts";

/** An admin sends a pending withdrawal to the provider's bank (see lib/payouts). */
export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const auth = await requireAdminApi();
    if ("response" in auth) return auth.response;

    const result = await sendWithdrawal(createAdminSupabase(), params.id, auth.user.id);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({ ok: true, message: result.message });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unexpected server error." }, { status: 500 });
  }
}
