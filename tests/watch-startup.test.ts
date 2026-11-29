import { afterEach, expect, it, vi } from "vitest";
import { BRIDGE_EVENT_ISOLATED_TO_MAIN } from "../src/config/youtube";
import adResponse from "./fixtures/player-with-ads.json";

const shieldAttribute = "ytclean-preroll-pending";

afterEach(() => {
  window.dispatchEvent(new CustomEvent(BRIDGE_EVENT_ISOLATED_TO_MAIN, { detail: { action: "PAUSE_SANITIZER" } }));
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it("reveals the playing watch video when the first playing event still has stale ad state", async () => {
  const { videoId, lengthSeconds } = adResponse.videoDetails;
  window.history.replaceState(null, "", `/watch?v=${videoId}`);
  const page = window as Window & { ytInitialPlayerResponse?: unknown };
  const player = document.createElement("div");
  const video = document.createElement("video");
  const getAdState = vi.fn().mockReturnValue(1);
  player.id = "movie_player";
  Object.assign(player, {
    getVideoData: () => ({ video_id: videoId }),
    getPlayerResponse: () => adResponse,
    getPlayerState: () => 1,
    getAdState
  });
  Object.defineProperties(video, {
    duration: { value: Number(lengthSeconds) },
    paused: { value: false },
    readyState: { value: 3 },
    HAVE_CURRENT_DATA: { value: 2 }
  });
  player.appendChild(video);
  document.body.appendChild(player);

  await import("../src/main/index");
  page.ytInitialPlayerResponse = adResponse;
  video.dispatchEvent(new Event("playing"));
  await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
  expect(document.documentElement.hasAttribute(shieldAttribute)).toBe(true);

  video.currentTime = 0.2;
  video.dispatchEvent(new Event("timeupdate"));
  expect(document.documentElement.hasAttribute(shieldAttribute)).toBe(true);

  getAdState.mockReturnValue(-1);
  video.currentTime = 0.4;
  video.dispatchEvent(new Event("timeupdate"));
  expect(document.documentElement.hasAttribute(shieldAttribute)).toBe(false);
});
