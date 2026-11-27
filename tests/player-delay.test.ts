import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  isRequestedContent,
  retryBufferedPlayback,
  type WatchPlayer
} from "../src/main/delay/player-delay";

describe("watch startup recovery", () => {
  let player: WatchPlayer;
  let video: HTMLVideoElement;
  let playVideo: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    playVideo = vi.fn();
    player = Object.assign(document.createElement("div"), {
      getVideoData: () => ({ video_id: "watch-video" }),
      getPlayerResponse: () => ({ videoDetails: { videoId: "watch-video", lengthSeconds: "210" } }),
      getAdState: () => -1,
      getPlayerState: () => 3,
      playVideo
    });
    video = document.createElement("video");
    Object.defineProperties(video, {
      duration: { value: 210.5, configurable: true },
      readyState: { value: 3, configurable: true },
      HAVE_FUTURE_DATA: { value: 3 },
      paused: { value: false, configurable: true }
    });
  });

  it("verifies the watch identity and content duration before handing off", () => {
    expect(isRequestedContent(player, video, "watch-video")).toBe(true);
    expect(isRequestedContent(player, video, "other-video")).toBe(false);
    Object.defineProperty(video, "duration", { value: 15 });
    expect(isRequestedContent(player, video, "watch-video")).toBe(false);
  });

  it("does not treat an active ad as content even with matching metadata", () => {
    player.getAdState = () => 1;
    expect(isRequestedContent(player, video, "watch-video")).toBe(false);
  });

  it("nudges the native player if it reports buffering with ready media", () => {
    retryBufferedPlayback(player, video);
    expect(playVideo).toHaveBeenCalledOnce();
  });

  it("leaves a deliberately paused video or genuinely unbuffered media alone", () => {
    Object.defineProperty(video, "paused", { value: true });
    retryBufferedPlayback(player, video);
    Object.defineProperties(video, {
      paused: { value: false },
      readyState: { value: 2 }
    });
    retryBufferedPlayback(player, video);
    expect(playVideo).not.toHaveBeenCalled();
  });
});
