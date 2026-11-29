// Provider payouts through Paystack Transfers (server only).
// Needs, on the Paystack account: Transfers enabled, OTP for transfers
// turned off (Settings → Preferences), and enough money in the balance.
// https://paystack.com/docs/transfers/single-transfers/

const API = "https://api.paystack.co";

export type Bank = { name: string; code: string; slug: string };

async function paystack<T>(path: string, init?: RequestInit): Promise<T> {
  const key = process.env.PAYSTACK_SECRET_KEY;
  if (!key) throw new Error("PAYSTACK_SECRET_KEY isn't set on the admin site.");
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...(init?.headers ?? {}) },
    cache: "no-store",
  });
  const json = (await res.json().catch(() => null)) as { status?: boolean; message?: string; data?: T } | null;
  if (!res.ok || !json?.status) throw new PaystackError(json?.message ?? `Paystack returned ${res.status}`);
  return json.data as T;
}

/** Paystack said no: nothing was sent. */
export class PaystackError extends Error {}

let banksCache: { at: number; list: Bank[] } | null = null;

export async function nigerianBanks(): Promise<Bank[]> {
  if (banksCache && Date.now() - banksCache.at < 6 * 3600_000) return banksCache.list;
  const list = await paystack<Bank[]>("/bank?country=nigeria&currency=NGN&perPage=500");
  banksCache = { at: Date.now(), list };
  return list;
}

// Short names providers type, mapped to words in Paystack's official names
const ALIASES: Record<string, string> = {
  gtb: "guaranty trust", gtbank: "guaranty trust", gtco: "guaranty trust",
  uba: "united bank for africa", fcmb: "first city monument", firstbank: "first bank of nigeria",
  first: "first bank of nigeria", stanbic: "stanbic ibtc", alat: "wema", opay: "opay", palmpay: "palmpay",
  moniepoint: "moniepoint", kuda: "kuda", union: "union bank", polaris: "polaris", sterling: "sterling",
};

const norm = (s: string) => s.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9 ]/g, " ")
  .replace(/\b(plc|limited|ltd|nigeria|nig|microfinance|mfb|digital|services|bank)\b/g, " ")
  .replace(/\s+/g, " ").trim();

/** The Paystack bank for a name a provider typed, or null if it isn't clear. */
export function matchBank(typed: string, banks: Bank[]): Bank | null {
  const raw = typed.toLowerCase().replace(/[^a-z0-9]/g, "");
  const want = norm(ALIASES[raw] ?? ALIASES[norm(typed).replace(/ /g, "")] ?? typed);
  if (!want) return null;
  const exact = banks.filter(b => norm(b.name) === want);
  if (exact.length === 1) return exact[0];
  const partial = banks.filter(b => { const n = norm(b.name); return n.includes(want) || (n.length > 3 && want.includes(n)); });
  if (partial.length === 1) return partial[0];
  // Several partial matches: prefer the shortest name (the main bank, not a subsidiary)
  if (partial.length > 1) return [...partial].sort((a, b) => a.name.length - b.name.length)[0];
  return null;
}

/** The account holder's name, as the bank has it. */
export async function resolveAccount(accountNumber: string, bankCode: string) {
  const data = await paystack<{ account_name: string }>(
    `/bank/resolve?account_number=${encodeURIComponent(accountNumber)}&bank_code=${encodeURIComponent(bankCode)}`,
  );
  return data.account_name;
}

/** True when two names clearly belong to the same person (word order and case ignored). */
export function namesMatch(a: string, b: string) {
  const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z ]/g, " ").split(/\s+/).filter(w => w.length > 1));
  const x = words(a), y = words(b);
  const shared = [...x].filter(w => y.has(w)).length;
  return shared >= Math.min(2, x.size, y.size) && shared > 0;
}

export async function createRecipient(name: string, accountNumber: string, bankCode: string) {
  const data = await paystack<{ recipient_code: string }>("/transferrecipient", {
    method: "POST",
    body: JSON.stringify({ type: "nuban", name, account_number: accountNumber, bank_code: bankCode, currency: "NGN" }),
  });
  return data.recipient_code;
}

/**
 * Starts a transfer. `reference` is the withdrawal id: Paystack refuses a
 * second transfer with the same reference, so a retry can never pay twice.
 * status is "success", "pending"/"received" (the webhook finishes it), or
 * "otp" (OTP is still on for the account).
 */
export async function sendTransfer(opts: { amountNaira: number; recipient: string; reference: string; reason: string }) {
  return paystack<{ status: string; transfer_code: string }>("/transfer", {
    method: "POST",
    body: JSON.stringify({
      source: "balance",
      amount: Math.round(opts.amountNaira * 100),
      recipient: opts.recipient,
      reference: opts.reference,
      reason: opts.reason,
      currency: "NGN",
    }),
  });
}
