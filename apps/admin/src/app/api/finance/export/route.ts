import { NextRequest, NextResponse } from "next/server";
import { createAdminSupabase } from "@/lib/supabase-server";
import { requireAdminApi } from "@/lib/admin-auth";
import { isIncome, loadLedger } from "@/lib/revenue";
import { RANGES, lagos, rangeBounds, rangeKey } from "@/lib/finance-period";

export const dynamic = "force-dynamic";

const KIND = { visit: "Home visit", pharmacy: "Medicines", lab: "Lab tests", refund: "Refund", payout: "Provider payout" };

// Quote every cell, and stop spreadsheet apps treating a value as a formula
function cell(v: string | number) {
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/** Every transaction in the period as CSV, for audits and investor reporting */
export async function GET(req: NextRequest) {
  const auth = await requireAdminApi();
  if ("response" in auth) return auth.response;

  const range = rangeKey(req.nextUrl.searchParams.get("range") ?? undefined);
  const { since } = rangeBounds(range);
  const rows = await loadLedger(createAdminSupabase(), since?.toISOString());

  const header = ["Date (Lagos)", "Type", "Reference", "Details", "Patient or provider", "Amount (NGN)", "Platform revenue (NGN)", "Partner share (NGN)", "Status"];
  const lines = [header.map(cell).join(",")];
  for (const r of [...rows].reverse()) {
    lines.push([
      lagos(r.at).toISOString().slice(0, 16).replace("T", " "),
      KIND[r.kind], r.ref, r.label, r.party,
      r.amount.toFixed(2),
      isIncome(r) ? r.revenue.toFixed(2) : "",
      isIncome(r) ? r.partner.toFixed(2) : "",
      r.status.replace(/_/g, " "),
    ].map(cell).join(","));
  }

  const today = lagos().toISOString().slice(0, 10);
  const name = `streetdocmd-transactions-${RANGES[range].label.toLowerCase().replace(/ /g, "-")}-${today}.csv`;
  return new NextResponse("﻿" + lines.join("\r\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "no-store",
    },
  });
}
