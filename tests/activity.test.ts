import { afterEach, describe, expect, it, vi } from "vitest";
import { addBlock, dateKey, EMPTY_ACTIVITY, getActivityDays } from "../src/activity/history";
import { ActivityTracker } from "../src/activity/tracker";

describe("local block activity", () => {
  afterEach(() => vi.useRealTimers());

  it("keeps lifetime totals while bounding recent entries and daily buckets", () => {
    let activity = EMPTY_ACTIVITY;
    const now = new Date(2026, 10, 27, 23, 45);

    for (let offset = 33; offset >= 0; offset--) {
      const day = new Date(now);
      day.setDate(day.getDate() - offset);
      activity = addBlock(activity, {
        kind: offset === 0 ? "skipped" : "bypassed",
        timestamp: day.getTime()
      });
    }

    expect(activity.totals).toEqual({ bypassed: 33, skipped: 1 });
    expect(Object.keys(activity.days)).toHaveLength(30);
    expect(activity.recent).toHaveLength(12);
    expect(getActivityDays(activity, 7, now).at(-1)).toMatchObject({
      key: dateKey(now),
      counts: { bypassed: 0, skipped: 1 }
    });
  });

  it("counts one fallback skip when repeated attempts lead to resumed content", () => {
    vi.useFakeTimers();
    const record = vi.fn();
    const tracker = new ActivityTracker(record);
    tracker.observe({ type: "SKIP_CLICKED" });
    tracker.observe({ type: "CONTENT_RESUMED" });
    tracker.observe({ type: "AD_CONFIRMED", signals: [] });
    for (let index = 0; index < 3; index++) tracker.observe({ type: "AD_ACCELERATED" });
    tracker.observe({ type: "AD_SEEKED" });
    tracker.observe({ type: "CONTENT_RESUMED" });
    tracker.observe({ type: "CONTENT_RESUMED" });
    vi.runAllTimers();
    expect(record.mock.calls).toEqual([["skipped"]]);
  });

  it("counts a verified bypass once even when a fallback attempt also ran", () => {
    vi.useFakeTimers();
    const record = vi.fn();
    const tracker = new ActivityTracker(record);
    const substitution = { type: "PLAYER_RESPONSE_SUBSTITUTED", candidateId: "clean", videoId: "video" } as const;
    const playing = {
      type: "TIMING_UPDATE",
      session: { videoId: "video", selectedCandidate: "clean", completed: true }
    } as const;

    tracker.observe({ type: "AD_CONFIRMED", signals: [] });
    tracker.observe({ type: "AD_SEEKED" });
    tracker.observe({ type: "CONTENT_RESUMED" });
    tracker.observe(substitution);
    expect(record).not.toHaveBeenCalled();
    tracker.observe(playing);
    tracker.observe(substitution);
    tracker.observe(playing);
    vi.runAllTimers();
    expect(record.mock.calls).toEqual([["bypassed"]]);
  });
});
