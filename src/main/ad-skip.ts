import { SKIP_SELECTORS } from "../config/youtube";
import { isElementVisible } from "../content/ad-detector";

const SKIP_COMPONENT = "skip-button";
// Overlay close buttons dismiss banners, not the linear ad.
const OFFERED_SKIP_SELECTORS = SKIP_SELECTORS.filter((selector) => !selector.includes("overlay-close"));
const MAX_REMEMBERED_LAYOUTS = 32;
const MAX_SCAN_DEPTH = 32;
const MIN_ATTEMPT_INTERVAL_MS = 250;

interface SkippablePlayer extends HTMLElement {
  onAdUxClicked?: (componentType: string, layoutId: string) => void;
  getPlayerResponse?: () => unknown;
}

/**
 * Return the layout ids that each ad's skip button reports to the player.
 *
 * Media ad layouts name them in `skipRequestedTrigger.triggeringLayoutId`.
 * Only ad fields are scanned, because a full player response is large.
 */
export function collectSkipLayoutIds(response: unknown, ids: string[] = []): string[] {
  const visit = (node: unknown, depth: number) => {
    if (!node || typeof node !== "object" || depth > MAX_SCAN_DEPTH) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }

    const record = node as Record<string, unknown>;
    const trigger = record.skipRequestedTrigger as { triggeringLayoutId?: unknown } | undefined;
    const layoutId = trigger?.triggeringLayoutId;
    if (typeof layoutId === "string" && layoutId && !ids.includes(layoutId)) ids.push(layoutId);
    for (const value of Object.values(record)) visit(value, depth + 1);
  };

  if (!response || typeof response !== "object" || Array.isArray(response)) return ids;
  const root = response as Record<string, unknown>;
  for (const [key, value] of Object.entries(root)) {
    if (/^ad/i.test(key)) visit(value, 0);
  }
  if (root.playerResponse && typeof root.playerResponse === "object") {
    collectSkipLayoutIds(root.playerResponse, ids);
  }
  return ids;
}

/**
 * Skip an ad once YouTube offers its skip button.
 *
 * The button rejects untrusted clicks and reports them as an abnormality. The
 * player's ad UX API performs the same skip for the active ad layout.
 */
export class AdSkipper {
  private remembered: string[] = [];
  private lastAttemptAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly targetDocument: Document = document) {}

  /** Remember skip layouts from ad responses that arrive after the player response. */
  public observeResponse(response: unknown): void {
    for (const id of collectSkipLayoutIds(response)) {
      const index = this.remembered.indexOf(id);
      if (index !== -1) this.remembered.splice(index, 1);
      this.remembered.push(id);
    }
    if (this.remembered.length > MAX_REMEMBERED_LAYOUTS) {
      this.remembered.splice(0, this.remembered.length - MAX_REMEMBERED_LAYOUTS);
    }
  }

  public reset(): void {
    this.remembered = [];
    this.lastAttemptAt = Number.NEGATIVE_INFINITY;
  }

  /** Returns true when the offered skip ended the current ad. */
  public skipOfferedAd(now = Date.now()): boolean {
    const player = this.targetDocument.querySelector<SkippablePlayer>("#movie_player");
    if (!player || typeof player.onAdUxClicked !== "function" ||
        !isAdShowing(player) || !hasOfferedSkip(player) ||
        now - this.lastAttemptAt < MIN_ATTEMPT_INTERVAL_MS) {
      return false;
    }
    this.lastAttemptAt = now;

    let current: unknown;
    try {
      current = player.getPlayerResponse?.();
    } catch {
      current = undefined;
    }
    const ids = collectSkipLayoutIds(current);
    for (let i = this.remembered.length - 1; i >= 0; i--) {
      if (!ids.includes(this.remembered[i])) ids.push(this.remembered[i]);
    }

    for (const id of ids) {
      try {
        player.onAdUxClicked(SKIP_COMPONENT, id);
      } catch {
        continue;
      }
      // The player exits the layout synchronously. Stop before a following ad
      // in the same break is skipped ahead of its own skip offer.
      if (!isAdShowing(player) || !hasOfferedSkip(player)) return true;
    }
    return false;
  }
}

function isAdShowing(player: HTMLElement): boolean {
  return player.classList.contains("ad-showing") || player.classList.contains("ad-interrupting");
}

function hasOfferedSkip(player: HTMLElement): boolean {
  return OFFERED_SKIP_SELECTORS.some((selector) => {
    const button = player.querySelector<HTMLElement>(selector);
    return Boolean(button && isElementVisible(button) && !button.hasAttribute("disabled") &&
      button.getAttribute("aria-disabled") !== "true");
  });
}

export const globalAdSkipper = new AdSkipper();
