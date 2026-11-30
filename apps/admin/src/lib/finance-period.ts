// Periods and chart buckets for the finance page, in Lagos time (UTC+1, no DST).

export const RANGES = {
  "30d": { label: "Last 30 days", days: 30, bucket: "day" },
  "90d": { label: "Last 90 days", days: 90, bucket: "week" },
  "12m": { label: "Last 12 months", days: 365, bucket: "month" },
  all: { label: "All time", days: 0, bucket: "month" },
} as const;
export type RangeKey = keyof typeof RANGES;
export type Bucket = "day" | "week" | "month";

const LAGOS = 3600_000;
const DAY = 86_400_000;

/** A Date whose UTC fields read as Lagos wall-clock time */
export const lagos = (t: number | string | Date = Date.now()) => new Date(new Date(t).getTime() + LAGOS);
/** The real instant of a Lagos wall-clock midnight */
const midnight = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d) - LAGOS);

export function rangeKey(v: string | undefined): RangeKey {
  return v && v in RANGES ? (v as RangeKey) : "90d";
}

export function startOf(unit: "day" | "week" | "month", t: number | string | Date = Date.now()) {
  const l = lagos(t);
  const [y, m, d] = [l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate()];
  if (unit === "month") return midnight(y, m, 1);
  if (unit === "week") return midnight(y, m, d - ((l.getUTCDay() + 6) % 7)); // weeks start on Monday
  return midnight(y, m, d);
}

/** Start of the selected range (null = all time) and of the equal period before it */
export function rangeBounds(key: RangeKey, now = Date.now()) {
  const r = RANGES[key];
  if (!r.days) return { since: null, prevSince: null };
  const since = new Date(startOf("day", now).getTime() - (r.days - 1) * DAY);
  return { since, prevSince: new Date(since.getTime() - r.days * DAY) };
}

/** Bucket key for a time: YYYY-MM-DD of the bucket's first Lagos day */
export function bucketKey(bucket: Bucket, t: string | number | Date) {
  return lagos(startOf(bucket, t)).toISOString().slice(0, 10);
}

/** Every bucket from `from` to now, oldest first, so empty periods still show */
export function bucketKeys(bucket: Bucket, from: Date, now = Date.now()) {
  const keys: string[] = [];
  let t = startOf(bucket, from);
  const end = startOf(bucket, now).getTime();
  while (t.getTime() <= end && keys.length < 400) {
    keys.push(lagos(t).toISOString().slice(0, 10));
    const l = lagos(t);
    t = bucket === "month"
      ? midnight(l.getUTCFullYear(), l.getUTCMonth() + 1, 1)
      : new Date(t.getTime() + (bucket === "week" ? 7 : 1) * DAY);
  }
  return keys;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Short axis label for a bucket key */
export function bucketLabel(bucket: Bucket, key: string) {
  const [y, m, d] = key.split("-").map(Number);
  if (bucket === "month") return `${MONTHS[m - 1]} ${String(y).slice(2)}`;
  return `${d} ${MONTHS[m - 1]}`;
}

/** Lagos date and time for tables and exports */
export function lagosDateTime(iso: string) {
  return new Date(iso).toLocaleString("en-GB", {
    timeZone: "Africa/Lagos", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
}
