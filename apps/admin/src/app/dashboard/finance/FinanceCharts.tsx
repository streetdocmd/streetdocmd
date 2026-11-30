"use client";

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export type StreamKey = "visit" | "pharmacy" | "lab";
export type ChartPoint = { label: string } & Record<StreamKey, number>;

// Each income stream keeps its colour on every chart. Slots 1–3 of the
// validated categorical palette, stepped separately for the dark surface
// (checked with the dataviz validator: CVD ΔE ≥ 12.6 in both modes). The
// light orange and aqua sit under 3:1 on white, so every chart also has a
// legend, a tooltip and the tables below it.
export const STREAMS: { key: StreamKey; label: string; color: string }[] = [
  { key: "visit", label: "Home visits", color: "var(--series-1)" },
  { key: "pharmacy", label: "Medicines", color: "var(--series-2)" },
  { key: "lab", label: "Lab tests", color: "var(--series-3)" },
];

export function VizStyles() {
  return (
    <style>{`
      .fin-viz { --series-1: #257de0; --series-2: #f47230; --series-3: #00b894; }
      .dark .fin-viz { --series-1: #338ced; --series-2: #e76624; --series-3: #00a888; }
    `}</style>
  );
}

const naira = (v: number) => `₦${Math.round(v).toLocaleString("en-NG")}`;
function compact(v: number) {
  const a = Math.abs(v);
  if (a >= 1_000_000) return `₦${(v / 1_000_000).toFixed(a >= 10_000_000 ? 0 : 1)}M`;
  if (a >= 1_000) return `₦${(v / 1_000).toFixed(a >= 10_000 ? 0 : 1)}k`;
  return `₦${v}`;
}

export function Legend() {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-600">
      {STREAMS.map(s => (
        <li key={s.key} className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} aria-hidden />
          {s.label}
        </li>
      ))}
    </ul>
  );
}

function ChartTooltip({ active, payload, label }: { active?: boolean; payload?: any[]; label?: string }) {
  if (!active || !payload?.length) return null;
  const total = payload.reduce((s, p) => s + Number(p.value ?? 0), 0);
  return (
    <div className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs shadow-card-md">
      <p className="mb-1 font-semibold text-gray-900">{label}</p>
      {[...payload].reverse().map(p => (
        <p key={p.dataKey} className="flex items-center justify-between gap-4 text-gray-600">
          <span className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-sm" style={{ background: p.color }} aria-hidden />
            {STREAMS.find(s => s.key === p.dataKey)?.label}
          </span>
          <span className="tabular-nums text-gray-900">{naira(Number(p.value ?? 0))}</span>
        </p>
      ))}
      <p className="mt-1 flex justify-between gap-4 border-t border-gray-100 pt-1 font-semibold text-gray-900">
        <span>Total</span><span className="tabular-nums">{naira(total)}</span>
      </p>
    </div>
  );
}

/** Stacked bars of the three income streams over time */
export function StreamBars({ data, empty }: { data: ChartPoint[]; empty: string }) {
  const hasData = data.some(d => d.visit || d.pharmacy || d.lab);
  if (!hasData) {
    return <div className="flex h-[240px] items-center justify-center text-sm text-gray-400">{empty}</div>;
  }
  // The rounded end goes on the top segment of each bar, whichever stream that is
  const top = (key: StreamKey) => (d: ChartPoint) => {
    const order = STREAMS.map(s => s.key);
    return order.slice(order.indexOf(key) + 1).every(k => !d[k]);
  };
  return (
    <div className="h-[240px]">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} barCategoryGap="22%">
          <CartesianGrid vertical={false} stroke="rgb(var(--b-line))" />
          <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: "rgb(var(--b-line))" }}
            tick={{ fill: "rgb(var(--t-muted))", fontSize: 11 }} interval="preserveStartEnd" minTickGap={12} />
          <YAxis tickFormatter={compact} tickLine={false} axisLine={false} width={52}
            tick={{ fill: "rgb(var(--t-muted))", fontSize: 11 }} />
          <Tooltip content={<ChartTooltip />} cursor={{ fill: "rgb(var(--t-muted) / 0.08)" }} />
          {STREAMS.map(s => (
            <Bar key={s.key} dataKey={s.key} stackId="a" fill={s.color} maxBarSize={36}
              stroke="rgb(var(--c-surface))" strokeWidth={1}
              shape={(props: any) => {
                const { x, y, width, height, fill, payload } = props;
                if (!height || height <= 0) return <g />;
                const r = top(s.key)(payload) ? Math.min(4, width / 2, height) : 0;
                // Rounded top corners only; the bottom sits square on the stack or baseline
                const d = `M${x},${y + height} V${y + r} Q${x},${y} ${x + r},${y} H${x + width - r} Q${x + width},${y} ${x + width},${y + r} V${y + height} Z`;
                return <path d={d} fill={fill} stroke="rgb(var(--c-surface))" strokeWidth={1} />;
              }} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
