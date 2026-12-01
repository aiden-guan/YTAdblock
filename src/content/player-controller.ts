import type { UserPlaybackState, BlockerEvent } from "../types/events";
import type { AdDetectionResult } from "./ad-detector";

export type ControllerEventCallback = (event: BlockerEvent) => void;

const AD_TAIL_SECONDS = 0.15;

export class PlayerController {
  private savedUserState: UserPlaybackState | null = null;

  constructor(
    private readonly playerElement: HTMLElement,
    private readonly onEvent?: ControllerEventCallback
  ) {}

  public getVideoElement(): HTMLVideoElement | null {
    return (
      this.playerElement.querySelector<HTMLVideoElement>("video.html5-main-video") ||
      this.playerElement.querySelector<HTMLVideoElement>("video")
    );
  }

  public snapshotUserState(): void {
    // Mark the ad state immediately even if the video node is replaced a moment
    // later. This lets cosmetic CSS hide current ad/end-card surfaces at once.
    this.playerElement.setAttribute("ytclean-ad-active", "true");

    if (this.savedUserState !== null) return;

    const video = this.getVideoElement();
    if (!video) return;

    const rate =
      video.playbackRate > 4 || video.playbackRate <= 0
        ? 1
        : video.playbackRate;

    this.savedUserState = {
      muted: video.muted,
      volume: video.volume,
      playbackRate: rate
    };
  }

  /**
   * Ask the page script to take an offered skip.
   *
   * The skip button rejects untrusted clicks and reports them to YouTube, so
   * the page script uses the player API instead. Event dispatch is synchronous,
   * so the ad state already reflects the result when this returns.
   */
  public requestSkip(detection: AdDetectionResult): boolean {
    const btn = detection.skipButtonElement;
    if (!btn) return false;

    if (
      btn.hasAttribute("disabled") ||
      btn.getAttribute("aria-disabled") === "true"
    ) {
      return false;
    }

    this.onEvent?.({ type: "SKIP_REQUESTED" });
    return !this.playerElement.classList.contains("ad-showing") &&
      !this.playerElement.classList.contains("ad-interrupting");
  }

  public muteAd(): void {
    const video = this.getVideoElement();
    if (video && !video.muted) video.muted = true;
  }

  public applyAccelerationAndMute(): void {
    const video = this.getVideoElement();
    if (!video || video.ended) return;

    try {
      video.muted = true;
      video.playbackRate = 16;
      if (video.paused) {
        void video.play().catch(() => {});
      }
      this.onEvent?.({ type: "AD_ACCELERATED" });
    } catch {
      try {
        video.muted = true;
        video.playbackRate = 8;
        if (video.paused) {
          void video.play().catch(() => {});
        }
        this.onEvent?.({ type: "AD_ACCELERATED" });
      } catch {
        // Ignore playback-rate failure.
      }
    }
  }

  public trySeekToEndOfAd(detection: AdDetectionResult): boolean {
    if (!detection.isConfirmedAd) {
      return false;
    }

    const video = this.getVideoElement();
    if (!video || video.ended || video.seeking || video.readyState < video.HAVE_CURRENT_DATA) {
      return false;
    }

    // Explicit ad-showing is sufficient. Without it, require a high-confidence
    // modern ad UI and cap duration so an accidental content false-positive
    // cannot fast-forward a long normal video.
    if (
      !detection.hasAdShowingClass &&
      (detection.score < 7 || !Number.isFinite(video.duration) || video.duration > 180)
    ) {
      return false;
    }

    const tail = video.duration - AD_TAIL_SECONDS;
    if (!Number.isFinite(tail) || !(tail > video.currentTime)) return false;

    try {
      // Play a tiny tail through YouTube's native completion path. Seeking
      // straight to duration can leave an unstarted ad waiting on its end frame.
      video.currentTime = tail;
      this.onEvent?.({ type: "AD_SEEKED" });
      return true;
    } catch {
      return false;
    }
  }

  public restoreUserState(emitContentResumed = true): void {
    const saved = this.savedUserState;
    this.playerElement.removeAttribute("ytclean-ad-active");

    if (!saved) return;

    const video = this.getVideoElement();
    if (video) {
      try {
        video.muted = saved.muted;
        video.volume = saved.volume;
        video.playbackRate = saved.playbackRate;
      } catch {
        // Ignore restoration error.
      }
    }

    this.savedUserState = null;
    if (emitContentResumed) {
      this.onEvent?.({ type: "CONTENT_RESUMED" });
    }
  }

  public getSavedUserState(): UserPlaybackState | null {
    return this.savedUserState ? { ...this.savedUserState } : null;
  }
}
