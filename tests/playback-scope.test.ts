import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MainWorldPlayerResponseSource } from "../src/main/source-interface";
import { globalPlaybackTiming } from "../src/main/playback-timing";
import adResponse from "./fixtures/player-with-ads.json";

const videoId = adResponse.videoDetails.videoId;

describe("watch response scope", () => {
  const onEvent = vi.fn();
  const nativeFetch = vi.fn<typeof window.fetch>();
  const injectedWindow = {
    location: new URL(`https://www.youtube.com/watch?v=${videoId}`),
    fetch: nativeFetch,
    dispatchEvent: vi.fn()
  };
  const source = new MainWorldPlayerResponseSource(injectedWindow as unknown as Window, onEvent);

  beforeEach(() => {
    onEvent.mockClear();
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
