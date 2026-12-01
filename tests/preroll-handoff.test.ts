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
    setVisibility("visible", false);
  });

  function setVisibility(state: DocumentVisibilityState, notify = true): void {
    Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
    if (notify) document.dispatchEvent(new Event("visibilitychange"));
  }

  function addVideo(props: Record<string, unknown>): HTMLVideoElement {
    const video = document.createElement("video");
    Object.defineProperty(video, "HAVE_CURRENT_DATA", { value: 2 });
    for (const [key, value] of Object.entries(props)) {
      Object.defineProperty(video, key, { value, configurable: true });
    }
    document.querySelector("#movie_player")!.appendChild(video);
    return video;
  }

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

  it("waits for a cold player to start its preroll after the candidate is ready", async () => {
    const player = document.querySelector("#movie_player")!;
    player.classList.remove("ad-showing");
    await handoff.prepare(videoId, "initial");
    vi.advanceTimersByTime(3_000);
    expect(loadVideoByPlayerVars).not.toHaveBeenCalled();

    player.classList.add("ad-showing");
    vi.advanceTimersByTime(25);
    expect(loadVideoByPlayerVars).toHaveBeenCalledOnce();
    expect(loadVideoByPlayerVars.mock.lastCall?.[0].raw_player_response).toBe(candidate.response);
  });

  it("holds the candidate while the tab loads in the background", async () => {
    setVisibility("hidden");
    await handoff.prepare(videoId, "initial");
    vi.advanceTimersByTime(30_000);
    expect(loadVideoByPlayerVars).not.toHaveBeenCalled();

    setVisibility("visible");
    expect(loadVideoByPlayerVars).toHaveBeenCalledOnce();
    expect(loadVideoByPlayerVars.mock.lastCall?.[0].raw_player_response).toBe(candidate.response);
  });

  it("times the candidate's startup only while the tab is visible", async () => {
    await handoff.prepare(videoId, "initial");
    expect(loadVideoByPlayerVars).toHaveBeenCalledOnce();

    setVisibility("hidden");
    vi.advanceTimersByTime(5_000);
    expect(loadVideoByPlayerVars).toHaveBeenCalledOnce();
    expect(handoff.isSwitching()).toBe(true);

    setVisibility("visible");
    vi.advanceTimersByTime(1_599);
    expect(loadVideoByPlayerVars).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    expect(loadVideoByPlayerVars).toHaveBeenCalledTimes(2);
    expect(loadVideoByPlayerVars.mock.lastCall?.[0].raw_player_response).toBe(original);
  });

  it("keeps a viewer's pause and switches if the preroll resumes", async () => {
    getPlayerState.mockReturnValue(2);
    await handoff.prepare(videoId, "initial");
    vi.advanceTimersByTime(1_000);
    expect(loadVideoByPlayerVars).not.toHaveBeenCalled();

    getPlayerState.mockReturnValue(1);
    vi.advanceTimersByTime(25);
    expect(loadVideoByPlayerVars).toHaveBeenCalledOnce();
  });

  it("stops waiting once the requested video plays natively", async () => {
    const player = document.querySelector("#movie_player")!;
    player.classList.remove("ad-showing");
    Object.assign(player, { getVideoData: () => ({ video_id: videoId }), getAdState: () => -1 });
    getPlayerState.mockReturnValue(1);
    const video = addVideo({
      duration: Number(original.videoDetails.lengthSeconds),
      paused: false,
      seeking: false,
      readyState: 4
    });
    await handoff.prepare(videoId, "player");
    vi.advanceTimersByTime(100);

    // A later rebuffer belongs to the viewer's playback, not to the preroll.
    getPlayerState.mockReturnValue(3);
    Object.defineProperty(video, "readyState", { value: 1 });
    vi.advanceTimersByTime(2_000);
    expect(loadVideoByPlayerVars).not.toHaveBeenCalled();
  });

  it("stops waiting when native playback progresses even if the reported duration differs", async () => {
    const player = document.querySelector("#movie_player")!;
    player.classList.remove("ad-showing");
    Object.assign(player, { getVideoData: () => ({ video_id: videoId }), getAdState: () => -1 });
    getPlayerState.mockReturnValue(1);
    const video = addVideo({ duration: 9_999, currentTime: 4, paused: false, seeking: false, readyState: 4 });
    await handoff.prepare(videoId, "player");
    vi.advanceTimersByTime(100);

    getPlayerState.mockReturnValue(3);
    Object.defineProperty(video, "readyState", { value: 1 });
    vi.advanceTimersByTime(2_000);
    expect(loadVideoByPlayerVars).not.toHaveBeenCalled();
  });

  it("keeps the candidate when YouTube drops a share parameter from the URL", async () => {
    const player = document.querySelector("#movie_player")!;
    player.classList.remove("ad-showing");
    testWindow.location.search = `?v=${videoId}&feature=shared&si=abc`;
    await handoff.prepare(videoId, "initial");

    testWindow.location.search = `?v=${videoId}`;
    player.classList.add("ad-showing");
    vi.advanceTimersByTime(25);
    expect(loadVideoByPlayerVars).toHaveBeenCalledOnce();
  });

  it("drops the candidate when the page moves to another video", async () => {
    const player = document.querySelector("#movie_player")!;
    player.classList.remove("ad-showing");
    await handoff.prepare(videoId, "initial");

    testWindow.location.search = "?v=otherVideo1";
    player.classList.add("ad-showing");
    vi.advanceTimersByTime(1_000);
    expect(loadVideoByPlayerVars).not.toHaveBeenCalled();
  });

  it("gives up after the visible handoff window", async () => {
    const player = document.querySelector("#movie_player")!;
    player.classList.remove("ad-showing");
    await handoff.prepare(videoId, "initial");
    vi.advanceTimersByTime(20_100);

    player.classList.add("ad-showing");
    vi.advanceTimersByTime(1_000);
    expect(loadVideoByPlayerVars).not.toHaveBeenCalled();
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
