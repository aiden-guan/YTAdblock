import {
  GLOBAL_INSTALL_KEY,
  BRIDGE_EVENT_ISOLATED_TO_MAIN,
  BRIDGE_EVENT_MAIN_TO_ISOLATED,
  FALLBACK_EVENT
} from "../config/youtube";
import { MainWorldPlayerResponseSource } from "./source-interface";
import { globalPlaybackTiming } from "./playback-timing";
import { getPageVideoId } from "./playback-scope";
import { PrerollHandoff } from "./preroll-handoff";
import { isRequestedContent, retryBufferedPlayback, type WatchPlayer } from "./delay/player-delay";
import { globalPrerollShield, isPlayerCurrentlyAdvertising } from "./preroll-shield";
import { globalAdSkipper } from "./ad-skip";
import type { BlockerEvent } from "../types/events";

(function initMainWorld() {
  const win = window as unknown as Record<symbol, boolean>;
  if (win[GLOBAL_INSTALL_KEY]) return;
  win[GLOBAL_INSTALL_KEY] = true;

  let enabled = true;
  let generation = 0;
  let playingVideoId: string | undefined;
  let retriedPlayback = false;
  let retryTimer: number | undefined;
  const prerollHandoff = new PrerollHandoff();

  const emitMainEvent = (event: BlockerEvent) => {
    window.dispatchEvent(new CustomEvent(BRIDGE_EVENT_MAIN_TO_ISOLATED, { detail: event }));
  };

  const emitTimingUpdate = () => {
    const session = globalPlaybackTiming.getCurrentSession();
    if (session) {
      emitMainEvent({ type: "TIMING_UPDATE", session });
    }
  };

  const source = new MainWorldPlayerResponseSource(window, (event) => {
    if (window.location.pathname === "/watch" && event.type === "PREROLL_DETECTED" &&
        event.videoId !== playingVideoId) {
      globalPrerollShield.handleEvent(event);
      if (event.source === "initial" && event.videoId) void prerollHandoff.prepare(event.videoId, "initial");
      if (event.source === "xhr" && event.videoId) void prerollHandoff.prepare(event.videoId, "player");
    }

    if (event.type === "PLAYER_RESPONSE_SUBSTITUTED" || event.type === "PLAYER_RESPONSE_SANITIZED") {
      emitTimingUpdate();
    }
  }, (videoId, original, fetchCandidate) => videoId === playingVideoId ||
    prerollHandoff.tryPrepareFromResponse(videoId, original, fetchCandidate));

  const resetHandoff = () => {
    generation++;
    playingVideoId = undefined;
    retriedPlayback = false;
    prerollHandoff.cancel();
    window.clearTimeout(retryTimer);
    retryTimer = undefined;
  };

  if (window.location.pathname === "/watch") {
    globalPrerollShield.preArmNavigation(getPageVideoId(window.location));
  }
  source.start();

  window.addEventListener("yt-navigate-start", () => {
    source.resetPlayback();
    resetHandoff();
    globalAdSkipper.reset();
    globalPlaybackTiming.finalizeSession();
    if (enabled) globalPrerollShield.preArmNavigation();
  });

  window.addEventListener("yt-navigate-finish", () => {
    if (window.location.pathname !== "/watch") globalPrerollShield.clear("navigation");
  });

  window.addEventListener(FALLBACK_EVENT, ((event: CustomEvent<BlockerEvent>) => {
    if (!enabled || window.location.pathname !== "/watch") return;
    if (event.detail?.type === "SKIP_REQUESTED") {
      if (globalAdSkipper.skipOfferedAd()) emitMainEvent({ type: "SKIP_CLICKED" });
      return;
    }
    const videoId = getPageVideoId(window.location);
    if (event.detail?.type === "AD_CONFIRMED" && videoId && videoId !== playingVideoId) {
      globalPrerollShield.armDetectedPreroll(videoId);
      void prerollHandoff.prepare(videoId, "player");
    }
    if (event.detail?.type === "PREROLL_CLEARED" && event.detail.reason === "content_resumed" &&
        !prerollHandoff.isSwitching()) {
      globalPrerollShield.handleEvent(event.detail);
    }
  }) as EventListener);

  const onVideoMilestone = (event: Event) => {
    const video = event.target;
    const videoId = getPageVideoId(window.location);
    if (!enabled || !videoId || !(video instanceof HTMLVideoElement)) return;
    if (event.type === "timeupdate" && (playingVideoId === videoId || video.currentTime <= 0)) return;

    const player = video.closest<WatchPlayer>("#movie_player");
    if (!player || !isPrimaryVideo(player, video)) return;

    const eventGeneration = generation;
    const canHandle = () => {
      if (!enabled || generation !== eventGeneration || videoId !== getPageVideoId(window.location) ||
          !player.isConnected || !isPrimaryVideo(player, video) || isPlayerCurrentlyAdvertising(player)) {
        return false;
      }
      if (globalPrerollShield.hasConfirmedPreroll() || prerollHandoff.isSwitching()) {
        return isRequestedContent(player, video, videoId);
      }
      const playerVideoId = player.getVideoData?.()?.video_id;
      return !playerVideoId || playerVideoId === videoId;
    };

    if (event.type !== "timeupdate" && window.location.pathname === "/watch" && videoId !== playingVideoId &&
        (player.classList.contains("ad-showing") || player.classList.contains("ad-interrupting"))) {
      void prerollHandoff.prepare(videoId, "player");
    }

    const confirmPlayback = () => {
      if (playingVideoId === videoId || video.paused || video.ended || video.seeking ||
          video.readyState < video.HAVE_CURRENT_DATA || !canHandle()) return;

      playingVideoId = videoId;
      globalPrerollShield.clearForContentPlayback(true);
      const candidateId = prerollHandoff.confirmPlaying(videoId);
      if (candidateId) {
        globalPlaybackTiming.setSelectedCandidate(candidateId, videoId);
        emitMainEvent({ type: "PLAYER_RESPONSE_SUBSTITUTED", candidateId, videoId });
      }
      globalPlaybackTiming.recordMilestone("VIDEO_PLAYING", videoId);
      emitTimingUpdate();
    };

    if (event.type === "playing") {
      // Let YouTube settle its ad classes before revealing the next frame.
      window.requestAnimationFrame(confirmPlayback);
      return;
    }

    if (event.type === "timeupdate") {
      // The first playing event can arrive before YouTube clears its ad UI.
      if (player.getPlayerState?.() === 1) confirmPlayback();
      return;
    }

    if (canHandle()) {
      globalPlaybackTiming.recordMilestone(
        event.type === "canplay" ? "VIDEO_CANPLAY" : "VIDEO_METADATA_LOADED",
        videoId
      );
      if (event.type === "canplay" && video.paused && globalPrerollShield.isActive() &&
          !globalPrerollShield.hasConfirmedPreroll() && isRequestedContent(player, video, videoId)) {
        globalPrerollShield.clear("content_resumed", videoId);
      }
    }

    if (event.type === "canplay" && globalPrerollShield.hasConfirmedPreroll() &&
        !retriedPlayback && retryTimer === undefined) {
      retryTimer = window.setTimeout(() => {
        retryTimer = undefined;
        if (playingVideoId === videoId || !canHandle() || !isRequestedContent(player, video, videoId)) return;
        retriedPlayback = true;
        retryBufferedPlayback(player, video);
      }, 200);
    }
  };

  window.addEventListener("playing", onVideoMilestone, true);
  window.addEventListener("timeupdate", onVideoMilestone, true);
  window.addEventListener("canplay", onVideoMilestone, true);
  window.addEventListener("loadedmetadata", onVideoMilestone, true);

  window.addEventListener(BRIDGE_EVENT_ISOLATED_TO_MAIN, ((e: CustomEvent) => {
    const detail = e.detail;
    if (!detail || typeof detail !== "object") return;

    if (detail.action === "PAUSE_SANITIZER") {
      enabled = false;
      source.stop();
      resetHandoff();
      globalPrerollShield.clear("navigation");
    } else if (detail.action === "RESUME_SANITIZER") {
      enabled = true;
      source.start();
    } else if (detail.action === "REQUEST_TIMING") {
      emitTimingUpdate();
    }
  }) as EventListener);
})();

function isPrimaryVideo(player: HTMLElement, video: HTMLVideoElement): boolean {
  return video === (player.querySelector("video.html5-main-video") ?? player.querySelector("video"));
}
