// Shared by the server page and the client charts. Kept out of the
// "use client" file: a server component importing a plain value from there
// gets a client reference, not the value.

export type StreamKey = "visit" | "pharmacy" | "lab";

// Each income stream keeps its colour on every chart. Slots 1–3 of the
// validated categorical palette, stepped separately for the dark surface
// (checked with the dataviz validator: CVD ΔE ≥ 12.6 in both modes). The
// light orange and aqua sit under 3:1 on white, so every chart also has a
// legend, a tooltip and the tables below it. Values live in VIZ_CSS.
export const STREAMS: { key: StreamKey; label: string; color: string }[] = [
  { key: "visit", label: "Home visits", color: "var(--series-1)" },
  { key: "pharmacy", label: "Medicines", color: "var(--series-2)" },
  { key: "lab", label: "Lab tests", color: "var(--series-3)" },
];

export const VIZ_CSS = `
  .fin-viz { --series-1: #257de0; --series-2: #f47230; --series-3: #00b894; }
  .dark .fin-viz { --series-1: #338ced; --series-2: #e76624; --series-3: #00a888; }
`;
