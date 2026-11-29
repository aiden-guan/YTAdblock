import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWorldPlayerResponseSource } from "../src/main/source-interface";
import { globalPlaybackTiming } from "../src/main/playback-timing";
import adResponse from "./fixtures/player-with-ads.json";

const videoId = adResponse.videoDetails.videoId;

describe("watch response scope", () => {
  const onEvent = vi.fn();
  const tryParallelHandoff = vi.fn().mockReturnValue(false);
  const nativeFetch = vi.fn<typeof window.fetch>();
  const injectedWindow = {
    location: new URL(`https://www.youtube.com/watch?v=${videoId}`),
    fetch: nativeFetch,
    dispatchEvent: vi.fn()
  };
  const source = new MainWorldPlayerResponseSource(injectedWindow as unknown as Window, onEvent, tryParallelHandoff);

  beforeEach(() => {
    onEvent.mockClear();
    tryParallelHandoff.mockReset().mockReturnValue(false);
    nativeFetch.mockReset();
    globalPlaybackTiming.reset();
    source.start();
  });

  afterEach(() => source.stop());

  it("leaves ad creatives, unknown players, and prefetched videos outside startup handling", async () => {
    for (const id of ["ux", "different-video", undefined]) {
      const response = Response.json({ ...adResponse, videoDetails: { videoId: id } });
      nativeFetch.mockResolvedValueOnce(response);
      const result = await injectedWindow.fetch("/youtubei/v1/player");
      expect(result).toBe(response);
    }

    expect(onEvent).not.toHaveBeenCalled();
    expect(globalPlaybackTiming.getCurrentSession()).toBeNull();
    expect(nativeFetch).toHaveBeenCalledTimes(3);
  });

  it("observes a preroll in the requested video's own player response", async () => {
    const response = Response.json({ playerResponse: adResponse });
    nativeFetch.mockResolvedValueOnce(response);
    expect(await injectedWindow.fetch("/youtubei/v1/player")).toBe(response);
    expect(onEvent).toHaveBeenCalledWith({ type: "PREROLL_DETECTED", videoId, source: "fetch" });
    expect(globalPlaybackTiming.getCurrentSession()?.videoId).toBe(videoId);
  });

  it("returns the watch response while the parallel candidate is still pending", async () => {
    const response = Response.json(adResponse);
    nativeFetch.mockResolvedValueOnce(response).mockImplementation(() => new Promise(() => {}));
    tryParallelHandoff.mockImplementationOnce((_id, _original, fetchCandidate) => {
      void fetchCandidate();
      return true;
    });

    const result = await injectedWindow.fetch("/youtubei/v1/player", {
      method: "POST",
      body: JSON.stringify({ videoId })
    });

    expect(result).toBe(response);
    expect(nativeFetch.mock.calls.length).toBeGreaterThan(1);
    expect(tryParallelHandoff).toHaveBeenCalledWith(videoId, adResponse, expect.any(Function));
    expect(globalPlaybackTiming.getCurrentSession()?.timestamps.PLAYER_RESPONSE_RETURNED_TO_YOUTUBE).toBeDefined();
  });

  it("ignores a request from before navigation even if the viewer returns to the same video", async () => {
    let completeFetch!: (response: Response) => void;
    nativeFetch.mockImplementationOnce(() => new Promise((resolve) => {
      completeFetch = resolve;
    }));

    const pending = injectedWindow.fetch("/youtubei/v1/player");
    source.resetPlayback();
    const response = Response.json(adResponse);
    completeFetch(response);

    expect(await pending).toBe(response);
    expect(onEvent).not.toHaveBeenCalled();
    expect(globalPlaybackTiming.getCurrentSession()).toBeNull();
  });
});
