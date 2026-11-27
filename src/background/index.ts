/**
 * YouTube Clean - Background Service Worker (Manifest V3)
 *
 * Initializes settings and stores local activity. Network-level DNR blocking is intentionally
 * not used: blocking YouTube ad/heartbeat requests can leave the player in an
 * ad-bound session and cause the full preroll-duration backoff this extension is
 * designed to avoid.
 */

import { ACTIVITY_STORAGE_KEY, addBlock, EMPTY_ACTIVITY } from "../activity/history";

let activityWrites: Promise<void> = Promise.resolve();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const kind = message?.kind;
  if (message?.type !== "RECORD_BLOCK" || (kind !== "bypassed" && kind !== "skipped") ||
      sender.id !== chrome.runtime.id || sender.frameId !== 0 ||
      !/^https:\/\/(?:www\.|m\.)?youtube\.com\//.test(sender.url ?? "")) {
    return false;
  }

  const entry = { kind, timestamp: Date.now() } as const;
  const write = activityWrites.then(async () => {
    const stored = await chrome.storage.local.get(ACTIVITY_STORAGE_KEY);
    const activity = addBlock(stored[ACTIVITY_STORAGE_KEY] ?? EMPTY_ACTIVITY, entry);
    await chrome.storage.local.set({ [ACTIVITY_STORAGE_KEY]: activity });
  });
  activityWrites = write.catch(() => {});
  void write.then(() => sendResponse(true), () => sendResponse(false));
  return true;
});

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get(["ytclean_settings"]);

  if (!existing || !existing.ytclean_settings) {
    await chrome.storage.local.set({
      ytclean_settings: {
        protectionEnabled: true,
        cosmeticFilteringEnabled: true,
        debugLoggingEnabled: false
      }
    });
  }
});
