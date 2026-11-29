import {
  globalAlternatePlayer,
  type AlternatePlayerManager,
  type AlternateSubstitutionResult
} from "./alternate-player/alternate-player";
import type { WatchPlayer, WatchPlayerResponse } from "./delay/player-delay";
import { getPageVideoId, getResponseVideoId } from "./playback-scope";
import { detectPrerollInfo } from "./preroll-detector";
import { globalPlaybackTiming } from "./playback-timing";

const CANDIDATE_BUDGET_MS = 1_100;
const PLAYER_READY_BUDGET_MS = 650;
const NATIVE_BUFFER_GRACE_MS = 250;
const STARTUP_WATCHDOG_MS = 1_600;
const POSITION_PARAMS = ["list", "index", "t", "start", "end", "clip", "continue"];

interface PlayerVarsPlayer extends WatchPlayer {
  loadVideoByPlayerVars?: (
    vars: { video_id: string; raw_player_response: unknown; autoplay: number },
    autoplay: boolean,
    playerType: number
  ) => void;
}

interface HandoffAttempt {
  videoId: string;
  url: string;
  timer?: number;
  candidateId?: string;
  playing?: boolean;
}

/**
 * Prepare a clean session in parallel with a watch-page preroll and give it
 * to YouTube's existing player as soon as its API is ready. Keep the candidate's
 * transport and player config together so they describe the same session.
 */
export class PrerollHandoff {
  private attempt?: HandoffAttempt;
  private generation = 0;

  constructor(
    private readonly targetWindow: Window = window,
    private readonly alternate: Pick<AlternatePlayerManager, "fetchCleanAlternateResponse"> = globalAlternatePlayer
  ) {}

  public async prepare(videoId: string, responseSource: "initial" | "player"): Promise<void> {
    const url = this.getEligibleWatchUrl(videoId);
    if (!url || this.attempt) return;

    // The initial-response setter emits synchronously, before its value is stored.
    const generation = this.generation;
    await Promise.resolve();
    if (this.attempt || this.generation !== generation || this.targetWindow.location.href !== url.href) return;

    try {
      const page = this.targetWindow as Window & {
        ytInitialPlayerResponse?: WatchPlayerResponse;
        ytcfg?: { get: (key: string) => unknown };
      };
      const player = this.getPlayer();
      const original = responseSource === "initial"
        ? page.ytInitialPlayerResponse
        : player?.getPlayerResponse?.();
      const config = page.ytcfg;
      const context = config?.get("INNERTUBE_CONTEXT");
      const preroll = detectPrerollInfo(original);

      if (!context || typeof context !== "object" || !original ||
          !isPlayableResponse(original, videoId) ||
          !(preroll.hasPreroll || (responseSource === "player" && hasAdState(player)))) {
        return;
      }

      globalPlaybackTiming.recordMilestone("PLAYER_RESPONSE_RECEIVED", videoId);
      globalPlaybackTiming.setPrerollInfo(preroll.hasPreroll ? preroll : { hasPreroll: true }, videoId);
      await this.runCandidate(url, videoId, original, () => this.alternate.fetchCleanAlternateResponse({
        context,
        videoId,
        playbackContext: {
          contentPlaybackContext: {
            signatureTimestamp: config?.get("STS"),
            html5Preference: "HTML5_PREF_WANTS",
            currentUrl: url.href
          }
        }
      }, videoId, { url: "/youtubei/v1/player?prettyPrint=false" }, CANDIDATE_BUDGET_MS));
    } catch {
      // The original player session is already running.
    }
  }

  public tryPrepareFromResponse(
    videoId: string,
    original: WatchPlayerResponse,
    fetchCandidate: () => Promise<AlternateSubstitutionResult | null>
  ): boolean {
    const url = this.getEligibleWatchUrl(videoId);
    if (!url || !isPlayableResponse(original, videoId)) return false;
    if (!this.attempt) {
      if (typeof this.getPlayer()?.loadVideoByPlayerVars !== "function") return false;
      void this.runCandidate(url, videoId, original, fetchCandidate);
    }
    return true;
  }

  private getEligibleWatchUrl(videoId: string): URL | undefined {
    const url = new URL(this.targetWindow.location.href);
    if (this.attempt && this.attempt.url !== url.href) this.cancel();
    if (url.pathname === "/watch" && getPageVideoId(url) === videoId && !url.hash &&
        !POSITION_PARAMS.some((key) => url.searchParams.has(key))) {
      return url;
    }
  }

  private async runCandidate(
    url: URL,
    videoId: string,
    original: WatchPlayerResponse,
    fetchCandidate: () => Promise<AlternateSubstitutionResult | null>
  ): Promise<void> {
    const attempt: HandoffAttempt = { videoId, url: url.href };
    this.attempt = attempt;
    try {
      const candidate = await fetchCandidate();
      if (candidate && this.isCurrent(attempt)) this.waitForPlayer(attempt, original, candidate);
    } catch {
      // The original player session is already running.
    }
  }

  public isSwitching(): boolean {
    return Boolean(this.attempt?.candidateId);
  }

  public confirmPlaying(videoId: string): string | undefined {
    const attempt = this.attempt;
    if (!attempt || attempt.videoId !== videoId || !this.isCurrent(attempt)) return undefined;
    this.targetWindow.clearTimeout(attempt.timer);
    attempt.playing = true;
    const candidateId = attempt.candidateId;
    attempt.candidateId = undefined;
    return candidateId;
  }

  public cancel(): void {
    this.generation++;
    this.targetWindow.clearTimeout(this.attempt?.timer);
    this.attempt = undefined;
  }

  private isCurrent(attempt: HandoffAttempt): boolean {
    return this.attempt === attempt && !attempt.playing && this.targetWindow.location.href === attempt.url;
  }

  private getPlayer(): PlayerVarsPlayer | null {
    return this.targetWindow.document.querySelector<PlayerVarsPlayer>("#movie_player");
  }

  private waitForPlayer(
    attempt: HandoffAttempt,
    original: unknown,
    candidate: AlternateSubstitutionResult
  ): void {
    const deadline = Date.now() + PLAYER_READY_BUDGET_MS;
    let bufferingSince: number | undefined;
    const check = () => {
      if (!this.isCurrent(attempt)) return;
      const player = this.getPlayer();
      const video = player?.querySelector<HTMLVideoElement>("video.html5-main-video") ??
        player?.querySelector<HTMLVideoElement>("video");

      try {
        const playerVideoId = player?.getVideoData?.()?.video_id;
        const state = player?.getPlayerState?.();
        const advertising = hasAdState(player);
        const currentPlayer = !playerVideoId || playerVideoId === attempt.videoId;
        if (currentPlayer && player?.loadVideoByPlayerVars) {
          if (state === 2 || (state === 1 && !advertising)) return;

          // YouTube can report the requested duration before the media has a playable frame.
          const stalled = playerVideoId === attempt.videoId && video && (state === 3 || state === -1) &&
            !video.paused && !video.seeking && video.readyState < video.HAVE_CURRENT_DATA;
          bufferingSince = stalled ? (bufferingSince ?? Date.now()) : undefined;
          if (advertising || (bufferingSince !== undefined && Date.now() - bufferingSince >= NATIVE_BUFFER_GRACE_MS)) {
            this.switchSession(attempt, player, original, candidate);
            return;
          }
        } else {
          bufferingSince = undefined;
        }
      } catch {
        return;
      }

      if (Date.now() < deadline) {
        attempt.timer = this.targetWindow.setTimeout(check, 25);
      }
    };
    check();
  }

  private switchSession(
    attempt: HandoffAttempt,
    player: PlayerVarsPlayer,
    original: unknown,
    candidate: AlternateSubstitutionResult
  ): void {
    const load = (response: unknown) => {
      player.loadVideoByPlayerVars?.({
        video_id: attempt.videoId,
        raw_player_response: response,
        autoplay: 1
      }, true, 1);
      player.playVideo?.();
    };

    const restore = () => {
      attempt.candidateId = undefined;
      if (!this.isCurrent(attempt) || !player.isConnected) return;
      try {
        const state = player.getPlayerState?.();
        if (state !== 1 && state !== 2) load(original);
      } catch {
        // Leave recovery to the native player.
      }
    };

    attempt.candidateId = candidate.candidateId;
    try {
      load(candidate.response);
    } catch {
      restore();
      return;
    }

    attempt.timer = this.targetWindow.setTimeout(restore, STARTUP_WATCHDOG_MS);
  }
}

function isPlayableResponse(response: WatchPlayerResponse, videoId: string): boolean {
  return getResponseVideoId(response) === videoId && response.playabilityStatus?.status === "OK" &&
    !response.videoDetails?.isLive && !response.videoDetails?.isLiveContent;
}

function hasAdState(player: HTMLElement | null): boolean {
  return Boolean(player && (player.classList.contains("ad-showing") ||
    player.classList.contains("ad-interrupting")));
}
