import type { ExtensionSettings, DiagnosticsExportReport } from "../types/events";
import { DEFAULT_SETTINGS, DEFAULT_COUNTERS } from "../types/events";
import { ACTIVITY_STORAGE_KEY, EMPTY_ACTIVITY } from "../activity/history";
import { ActivityView } from "./activity-view";

const SETTINGS_KEY = "ytclean_settings";

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

document.addEventListener("DOMContentLoaded", async () => {
  const protection = element<HTMLButtonElement>("toggle-protection");
  const checkCosmetic = element<HTMLInputElement>("check-cosmetic");
  const checkDebug = element<HTMLInputElement>("check-debug");
  const status = element("system-status");
  const feedback = element("export-feedback");
  const activity = new ActivityView();

  let settings = { ...DEFAULT_SETTINGS };
  let activeTabId: number | undefined;
  let feedbackTimer: ReturnType<typeof setTimeout>;

  function renderSettings() {
    protection.setAttribute("aria-checked", String(settings.protectionEnabled));
    element("protection-badge").textContent = settings.protectionEnabled ? "On" : "Off";
    checkCosmetic.checked = settings.cosmeticFilteringEnabled;
    checkDebug.checked = settings.debugLoggingEnabled;
  }

  async function saveSettings(updated: Partial<ExtensionSettings>) {
    const previous = settings;
    const next = { ...settings, ...updated };
    settings = next;
    renderSettings();
    try {
      await chrome.storage.local.set({ [SETTINGS_KEY]: next });
    } catch {
      settings = previous;
      renderSettings();
      feedback.textContent = "Chrome couldn’t save this setting.";
    }
  }

  async function loadTabStatus() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      activeTabId = tab?.id;
      if (activeTabId === undefined) return;
      const response = await chrome.tabs.sendMessage(activeTabId, { type: "GET_STATUS" });
      if (!response) return;
      status.textContent = response.health?.isDegraded ? "Degraded" : "Healthy";

      const session = response.startupDiagnostics?.lastSession;
      if (!session) return;
      element("timing-preroll").textContent = session.prerollInfo?.hasPreroll ? "Yes" : "No";
      element("timing-estimated-preroll").textContent = seconds(session.prerollInfo?.estimatedDurationMs);
      element("timing-selected-client").textContent = session.selectedCandidate || "—";
      element("timing-avoided-wait").textContent = seconds(session.avoidedPrerollWaitMs);
      element("timing-suspected-cause").textContent = session.suspectedCause === "NONE"
        ? "None"
        : session.suspectedCause?.toLowerCase().replaceAll("_", " ") ?? "—";
    } catch {
      // The active tab may not have a YouTube content script.
    }
  }

  protection.addEventListener("click", () => {
    void saveSettings({ protectionEnabled: !settings.protectionEnabled });
  });
  checkCosmetic.addEventListener("change", () => {
    void saveSettings({ cosmeticFilteringEnabled: checkCosmetic.checked });
  });
  checkDebug.addEventListener("change", () => {
    void saveSettings({ debugLoggingEnabled: checkDebug.checked });
  });

  element("btn-export-diagnostics").addEventListener("click", async () => {
    let report: DiagnosticsExportReport | undefined;
    if (activeTabId !== undefined) {
      try {
        report = await chrome.tabs.sendMessage(activeTabId, { type: "EXPORT_DIAGNOSTICS" });
      } catch {
        // Export the extension's local settings when no YouTube tab responds.
      }
    }
    report ??= {
      extensionVersion: chrome.runtime.getManifest().version,
      userAgent: navigator.userAgent,
      url: "",
      pageType: "other",
      counters: { ...DEFAULT_COUNTERS },
      settings: { ...settings },
      health: { isDegraded: false, recentErrorCount: 0 },
      recentEvents: []
    };

    const json = JSON.stringify(report, null, 2);
    clearTimeout(feedbackTimer);
    try {
      await navigator.clipboard.writeText(json);
      feedback.textContent = "Diagnostics copied.";
    } catch {
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `ytclean-diagnostics-${Date.now()}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
      feedback.textContent = "Diagnostics downloaded.";
    }
    feedbackTimer = setTimeout(() => { feedback.textContent = ""; }, 3_000);
  });

  void loadTabStatus();
  activity.update(EMPTY_ACTIVITY);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[SETTINGS_KEY]) {
      settings = { ...DEFAULT_SETTINGS, ...changes[SETTINGS_KEY].newValue };
      renderSettings();
    }
    if (changes[ACTIVITY_STORAGE_KEY]) {
      activity.update(changes[ACTIVITY_STORAGE_KEY].newValue ?? EMPTY_ACTIVITY);
    }
  });

  try {
    const stored = await chrome.storage.local.get([SETTINGS_KEY, ACTIVITY_STORAGE_KEY]);
    settings = { ...DEFAULT_SETTINGS, ...stored[SETTINGS_KEY] };
    renderSettings();
    activity.update(stored[ACTIVITY_STORAGE_KEY] ?? EMPTY_ACTIVITY, true);
  } catch {
    element("empty-history").textContent = "Chrome couldn’t read your activity.";
  }
});

function seconds(milliseconds?: number): string {
  return milliseconds === undefined ? "—" : `${(milliseconds / 1000).toFixed(1)}s`;
}
