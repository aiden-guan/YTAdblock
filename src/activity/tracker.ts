import type { BlockerEvent } from "../types/events";
import type { BlockKind } from "./history";

export class ActivityTracker {
  private confirmed = false;
  private attempted = false;
  private skipTimer?: ReturnType<typeof setTimeout>;
  private candidate?: { videoId?: string; candidateId: string };
  private bypassRecorded = false;

  constructor(private readonly record: (kind: BlockKind) => void) {}

  public observe(event: BlockerEvent): void {
    switch (event.type) {
      case "AD_CONFIRMED":
        this.confirmed = true;
        break;
      case "SKIP_CLICKED":
      case "AD_ACCELERATED":
      case "AD_SEEKED":
        if (this.confirmed) this.attempted = true;
        break;
      case "CONTENT_RESUMED":
        if (this.confirmed && this.attempted) {
          // The native player confirms a bypass on the first content frame,
          // just after the fallback restores the viewer's audio settings.
          this.flushSkip();
          this.skipTimer = setTimeout(() => this.flushSkip(), 250);
        }
        this.confirmed = false;
        this.attempted = false;
        break;
      case "PLAYER_RESPONSE_SUBSTITUTED":
        if (!this.bypassRecorded) this.candidate = event;
        break;
      case "TIMING_UPDATE":
        if (this.candidate && event.session?.completed &&
            event.session.videoId === this.candidate.videoId &&
            event.session.selectedCandidate === this.candidate.candidateId) {
          this.cancelSkip();
          this.confirmed = false;
          this.attempted = false;
          this.candidate = undefined;
          this.bypassRecorded = true;
          this.record("bypassed");
        }
        break;
    }
  }

  public resetForNavigation(): void {
    this.flushSkip();
    this.confirmed = false;
    this.attempted = false;
    this.candidate = undefined;
    this.bypassRecorded = false;
  }

  public cancel(): void {
    this.cancelSkip();
    this.resetForNavigation();
  }

  private flushSkip(): void {
    if (this.skipTimer === undefined) return;
    this.cancelSkip();
    this.record("skipped");
  }

  private cancelSkip(): void {
    clearTimeout(this.skipTimer);
    this.skipTimer = undefined;
  }
}
