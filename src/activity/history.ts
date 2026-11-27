export const ACTIVITY_STORAGE_KEY = "ytclean_activity";
export type BlockKind = "bypassed" | "skipped";

export interface BlockCounts {
  bypassed: number;
  skipped: number;
}

export interface BlockEntry {
  kind: BlockKind;
  timestamp: number;
}

export interface BlockActivity {
  totals: BlockCounts;
  days: Record<string, BlockCounts>;
  recent: BlockEntry[];
}

export const EMPTY_ACTIVITY: BlockActivity = {
  totals: { bypassed: 0, skipped: 0 },
  days: {},
  recent: []
};

export function dateKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function addBlock(activity: BlockActivity, entry: BlockEntry): BlockActivity {
  const date = new Date(entry.timestamp);
  const day = dateKey(date);
  date.setDate(date.getDate() - 29);
  const cutoff = dateKey(date);
  const counts = activity.days[day] ?? EMPTY_ACTIVITY.totals;
  const days = Object.fromEntries(Object.entries(activity.days).filter(([key]) => key >= cutoff));

  days[day] = { ...counts, [entry.kind]: counts[entry.kind] + 1 };
  return {
    totals: { ...activity.totals, [entry.kind]: activity.totals[entry.kind] + 1 },
    days,
    recent: [entry, ...activity.recent].slice(0, 12)
  };
}

export function getActivityDays(activity: BlockActivity, range: 7 | 30, now = new Date()) {
  const date = new Date(now);
  // Noon avoids missing or repeated midnight during local clock changes.
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() - range + 1);

  return Array.from({ length: range }, () => {
    const key = dateKey(date);
    const day = { key, date: new Date(date), counts: activity.days[key] ?? EMPTY_ACTIVITY.totals };
    date.setDate(date.getDate() + 1);
    return day;
  });
}
