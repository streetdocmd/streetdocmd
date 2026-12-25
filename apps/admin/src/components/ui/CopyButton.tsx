"use client";
import { useState } from "react";
import { Check, Copy } from "lucide-react";

/** Copies a value (e.g. an account number) to the clipboard. */
export default function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked: the value is still on screen to select */ }
  }
  return (
    <button type="button" onClick={copy} aria-label={copied ? "Copied" : `${label} ${value}`}
      className="inline-flex items-center gap-1 rounded-md border border-gray-200 bg-white px-1.5 py-0.5 text-xs font-medium text-gray-600 hover:bg-gray-50">
      {copied ? <Check size={12} aria-hidden className="text-green-600" /> : <Copy size={12} aria-hidden />}
      {copied ? "Copied" : label}
    </button>
  );
}
