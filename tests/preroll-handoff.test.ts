import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrerollHandoff } from "../src/main/preroll-handoff";
import type { AlternateSubstitutionResult } from "../src/main/alternate-player/alternate-player";
import original from "./fixtures/player-with-ads.json";

const videoId = original.videoDetails.videoId;
const candidate = {
  candidateId: "candidate",
  response: { streamingData: { example: true }, playerConfig: { example: true } }
};

describe("native preroll handoff", () => {
  const fetchCleanAlternateResponse = vi.fn<() => Promise<AlternateSubstitutionResult | null>>();
  const loadVideoByPlayerVars = vi.fn();
  const playVideo = vi.fn();
  const getPlayerState = vi.fn();
  const testWindow = {
    location: new URL(`https://www.youtube.com/watch?v=${videoId}`),
    document,
    setTimeout: (fn: () => void, ms: number) => window.setTimeout(fn, ms),
    clearTimeout: (timer: number) => window.clearTimeout(timer),
    ytcfg: { get: (key: string) => key === "INNERTUBE_CONTEXT" ? { client: {} } : 123 },
    ytInitialPlayerResponse: original
  } as unknown as Window;
  let handoff: PrerollHandoff;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchCleanAlternateResponse.mockReset();
    fetchCleanAlternateResponse.mockResolvedValue(candidate);
    getPlayerState.mockReturnValue(-1);
    loadVideoByPlayerVars.mockClear();
    playVideo.mockClear();
    testWindow.location.search = `?v=${videoId}`;
    handoff = new PrerollHandoff(testWindow, { fetchCleanAlternateResponse });
    const player = Object.assign(document.createElement("div"), {
      id: "movie_player",
      className: "ad-showing",
      loadVideoByPlayerVars,
      playVideo,
      getPlayerState,
      getPlayerResponse: () => original
    });
    document.body.appendChild(player);
  });

  afterEach(() => {
    handoff.cancel();
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it("passes a complete clean session to the native player and confirms the first content playback", async () => {
    await handoff.prepare(videoId, "initial");
    expect(loadVideoByPlayerVars).toHaveBeenCalledWith({
      video_id: videoId,
      raw_player_response: candidate.response,
      autoplay: 1
    }, true, 1);
    expect(playVideo).toHaveBeenCalledOnce();
    expect(handoff.confirmPlaying(videoId)).toBe(candidate.candidateId);
    vi.advanceTimersByTime(2_000);
    expect(loadVideoByPlayerVars).toHaveBeenCalledOnce();
  });

  it("restores the original session if the clean one fails to start", async () => {
    await handoff.prepare(videoId, "player");
    vi.advanceTimersByTime(1_600);
    expect(loadVideoByPlayerVars).toHaveBeenCalledTimes(2);
    expect(loadVideoByPlayerVars.mock.lastCall?.[0].raw_player_response).toBe(original);
  });

  it("never switches after navigation invalidates the pending candidate", async () => {
    let complete!: (result: AlternateSubstitutionResult) => void;
    fetchCleanAlternateResponse.mockImplementationOnce(() => new Promise((resolve) => {
      complete = resolve;
    }));
    const pending = handoff.prepare(videoId, "initial");
    await Promise.resolve();

    handoff.cancel();
    complete(candidate);
    await pending;
    expect(loadVideoByPlayerVars).not.toHaveBeenCalled();
  });

  it("ignores a pending candidate once native content has started", async () => {
    let complete!: (result: AlternateSubstitutionResult) => void;
    const pending = new Promise<AlternateSubstitutionResult>((resolve) => { complete = resolve; });
    expect(handoff.tryPrepareFromResponse(videoId, original, () => pending)).toBe(true);

    handoff.confirmPlaying(videoId);
    complete(candidate);
    await pending;
    vi.advanceTimersByTime(2_000);

    expect(loadVideoByPlayerVars).not.toHaveBeenCalled();
  });

  it("allows native buffering to finish before switching sessions", async () => {
    const player = document.querySelector("#movie_player")!;
    player.classList.remove("ad-showing");
    Object.assign(player, { getVideoData: () => ({ video_id: videoId }) });
    getPlayerState.mockReturnValue(3);
    const video = document.createElement("video");
    Object.defineProperties(video, {
      paused: { value: false },
      HAVE_CURRENT_DATA: { value: 2 },
      readyState: { value: 0, configurable: true }
    });
    player.appendChild(video);
    expect(handoff.tryPrepareFromResponse(videoId, original, async () => candidate)).toBe(true);
    await Promise.resolve();
    vi.advanceTimersByTime(200);
    expect(loadVideoByPlayerVars).not.toHaveBeenCalled();

    Object.defineProperty(video, "readyState", { value: 3 });
    vi.advanceTimersByTime(450);
    expect(loadVideoByPlayerVars).not.toHaveBeenCalled();
  });

  it("recovers an unstarted watch player when its media is waiting after the ad", async () => {
    const player = document.querySelector("#movie_player")!;
    player.classList.remove("ad-showing");
    Object.assign(player, { getVideoData: () => ({ video_id: videoId }) });
    const video = document.createElement("video");
    Object.defineProperties(video, {
      duration: { value: Number(original.videoDetails.lengthSeconds) },
      paused: { value: true, configurable: true },
      HAVE_CURRENT_DATA: { value: 2 },
      readyState: { value: 0 }
    });
    player.appendChild(video);
    expect(handoff.tryPrepareFromResponse(videoId, original, async () => candidate)).toBe(true);
    await Promise.resolve();
    vi.advanceTimersByTime(300);
    expect(loadVideoByPlayerVars).not.toHaveBeenCalled();

    Object.defineProperty(video, "paused", { value: false });
    vi.advanceTimersByTime(300);
    expect(loadVideoByPlayerVars).toHaveBeenCalledOnce();
    expect(loadVideoByPlayerVars.mock.lastCall?.[0].raw_player_response).toBe(candidate.response);
  });

  it("leaves a timestamped link or a paused player in its original session", async () => {
    testWindow.location.search = `?v=${videoId}&t=20`;
    expect(handoff.tryPrepareFromResponse(videoId, original, fetchCleanAlternateResponse)).toBe(false);
    await handoff.prepare(videoId, "initial");
    expect(fetchCleanAlternateResponse).not.toHaveBeenCalled();

    testWindow.location.search = `?v=${videoId}`;
    getPlayerState.mockReturnValue(2);
    await handoff.prepare(videoId, "initial");
    expect(loadVideoByPlayerVars).not.toHaveBeenCalled();
  });
});
