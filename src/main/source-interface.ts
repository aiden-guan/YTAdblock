import type { BlockerEvent, PlayerResponseSource } from "../types/events";
import { installFetchInterceptor, type TryParallelPrerollHandoff } from "./fetch-interceptor";
import { installInitialPlayerResponseHook } from "./initial-response";
import { installXhrInterceptor } from "./xhr-interceptor";
import { BRIDGE_EVENT_MAIN_TO_ISOLATED } from "../config/youtube";
import { globalAlternatePlayer } from "./alternate-player/alternate-player";
import { getPageVideoId, type CapturePlaybackGuard } from "./playback-scope";

export type EventDispatcher = (event: BlockerEvent) => void;

/**
 * Default Main-World player response interception source.
 * Operates in the page's MAIN execution world at document_start.
 */
export class MainWorldPlayerResponseSource implements PlayerResponseSource {
  private teardownFetch?: () => void;
  private teardownInitial?: () => void;
  private teardownXhr?: () => void;
  private isRunning = false;
  private navigationGeneration = 0;
  private readonly capturePlaybackGuard: CapturePlaybackGuard = () => {
    const generation = this.navigationGeneration;
    return (videoId) => this.isRunning &&
      generation === this.navigationGeneration &&
      Boolean(videoId) && videoId === getPageVideoId(this.targetWindow.location);
  };

  constructor(
    private readonly targetWindow: Window = window,
    private readonly onEvent?: EventDispatcher,
    private readonly tryParallelHandoff?: TryParallelPrerollHandoff
  ) {}

  public start(): void {
    if (this.isRunning) return;
    this.isRunning = true;

    const dispatch = (event: BlockerEvent) => {
      this.onEvent?.(event);
      try {
        // Dispatch custom event across boundary to isolated world content script
        const domEvent = new CustomEvent(BRIDGE_EVENT_MAIN_TO_ISOLATED, {
          detail: event
        });
        this.targetWindow.dispatchEvent(domEvent);
      } catch {
        // Ignore boundary dispatch errors
      }
    };

    this.teardownInitial = installInitialPlayerResponseHook(this.targetWindow, dispatch, this.capturePlaybackGuard);
    this.teardownFetch = installFetchInterceptor(
      this.targetWindow, dispatch, globalAlternatePlayer, this.capturePlaybackGuard, this.tryParallelHandoff
    );
    this.teardownXhr = installXhrInterceptor(this.targetWindow, dispatch, this.capturePlaybackGuard);
  }

  public resetPlayback(): void {
    this.navigationGeneration++;
    globalAlternatePlayer.abortAllPending();
  }

  public stop(): void {
    if (!this.isRunning) return;
    this.isRunning = false;
    this.resetPlayback();

    this.teardownFetch?.();
    this.teardownInitial?.();
    this.teardownXhr?.();
  }
}
