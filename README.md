# YouTube Clean

An open-source Chromium extension that blocks YouTube ad breaks inside the native player, with a recovery path for prerolls that leave playback spinning at 0:00. The source is available under the [MIT License](LICENSE).

[Download the ZIP](https://github.com/aiden-guan/YTAdblock/releases/latest/download/youtube-clean.zip) · [Install](#install) · [How it works](#architecture) · [Changelog](CHANGELOG.md)

<img src="assets/readme/dashboard.png" width="480" alt="YouTube Clean extension popup with lifetime and daily block totals, a seven-day stacked bar chart, and recent blocks.">

*Chromium capture of the built extension using sample activity.*

## What it does

A preroll can tie up playback even after its ad metadata is removed. YouTube Clean checks for an alternate session for the same video and hands the native player compatible playback data when a candidate passes validation. The original session remains available for recovery.

| Playback | Activity |
| --- | --- |
| **Preroll recovery.** Prepares a clean session while an eligible watch page starts. | **7-day and 30-day charts.** Inspect daily totals and see how many prerolls were bypassed and ad breaks skipped. |
| **Native fallback.** Uses YouTube's skip control when available, then mutes and completes confirmed ad media. | **Recent blocks.** View timestamps and lifetime totals stored in the current Chrome profile. |

## Install

Use Chrome or Chromium **111 or later**.

1. [Download `youtube-clean.zip`](https://github.com/aiden-guan/YTAdblock/releases/latest/download/youtube-clean.zip) and extract it to a folder you want to keep.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Choose **Load unpacked** and select the extracted folder containing `manifest.json`.

Open YouTube and select **YouTube Clean** from Chrome’s Extensions menu to check protection and view your activity. To update, replace the files in the same folder with the new release, select **Reload** on the extension card, and refresh open YouTube tabs. Using the same folder preserves your settings and activity.

### Build from source

Use Node.js **22**, the version used by CI.

```bash
git clone https://github.com/aiden-guan/YTAdblock.git
cd YTAdblock
npm install
npm run build
```

Follow the same **Load unpacked** steps and select the repository's `dist` directory. After rebuilding, reload the extension and refresh open YouTube tabs.

## Architecture

```mermaid
flowchart TD
    YT["YouTube watch page and player responses"]

    subgraph Main["Page script · MAIN world"]
        Scope["Match the active video and navigation"]
        Race["Detect preroll and race candidate sessions"]
        Return["Substitute fetch response or hand off to native player"]
        Scope --> Race --> Return
    end

    subgraph Isolated["Extension content script · isolated world"]
        Fallback["Skip or complete a confirmed ad break"]
        Tracker["Track a completed block"]
        Fallback --> Tracker
    end

    subgraph Extension["Extension process"]
        Worker["Service worker serializes activity writes"]
        Store[("chrome.storage.local")]
        Popup["Popup totals, chart, and timestamps"]
        Worker --> Store --> Popup
    end

    YT --> Scope
    YT --> Fallback
    Return -->|"Content playback verified"| Tracker
    Tracker --> Worker
```

1. At `document_start`, the page script observes YouTube's inline player data, fetch responses, and XHR. A navigation guard ties the observation to the requested video. [Player response source](src/main/source-interface.ts)
2. A preroll starts a bounded candidate race. A candidate must match the video ID, be playable, have no detected preroll, and pass a media request probe. [Candidate race](src/main/alternate-player/alternate-player.ts) · [Response checks](src/main/alternate-player/response-validator.ts)
3. The fetch path merges candidate streams into the web response. On eligible watch pages, a native handoff loads the candidate session with its player configuration and monitors startup. [Fetch interceptor](src/main/fetch-interceptor.ts) · [Native handoff](src/main/preroll-handoff.ts)
4. The isolated script observes ad signals, attempts a skip, and restores the viewer's playback settings when it exits the ad state. [Playback state machine](src/content/state-machine.ts)
5. The activity tracker coalesces skip attempts and successful handoffs. A serialized worker write updates profile-local lifetime counts, recent timestamps, and daily buckets. [Activity tracker](src/activity/tracker.ts) · [Service worker](src/background/index.ts)

### Starting playback from a complete session

YouTube can retain an ad-bound stream even after its preroll fields disappear. The native path copies a complete candidate response so its transport and player configuration stay together. It races for up to 1,100 ms while YouTube starts, switches only when the player is eligible, and can restore the original session if the replacement stalls. The fetch path uses an 800 ms candidate budget. Both paths depend on candidate availability and browser playback support. [Native handoff](src/main/preroll-handoff.ts) · [Fetch substitution](src/main/fetch-interceptor.ts)

### Keeping the right video visible

YouTube requests player data for ad creatives and prefetched videos alongside the active watch request. The page script scopes those responses to the active video and invalidates pending work at navigation. Confirmed prerolls keep the cover until playback is verified or fallback recovery clears it. This favors hiding ad frames during ambiguous transitions, which can briefly leave the poster visible. [Playback scope](src/main/playback-scope.ts) · [Preroll shield](src/main/preroll-shield.ts)

### Counting an ad break once

A single break can trigger several skip, seek, and acceleration attempts. The tracker waits for the completion signal and gives a verified bypass precedence when both paths handled the same break. The service worker serializes read-modify-write operations from multiple tabs. Activity keeps lifetime counts, daily buckets for the chart's 30-day window, and up to 12 recent timestamps. [Event tracking](src/activity/tracker.ts) · [Activity history](src/activity/history.ts)

## Code map

| Location | Responsibility |
| --- | --- |
| [`src/main/`](src/main/) | Native player handling, response checks, alternate clients, and startup timing. |
| [`src/content/`](src/content/) | Ad detection, watch and Shorts adapters, cosmetic filtering, and diagnostics. |
| [`src/activity/`](src/activity/) · [`src/background/`](src/background/) | Activity event counting and local storage writes. |
| [`src/popup/`](src/popup/) | Popup UI, activity chart, settings, and diagnostic export. |
| [`tests/`](tests/) · [`ci.yml`](.github/workflows/ci.yml) | Vitest fixtures and GitHub Actions verification. |

The extension uses TypeScript, native browser APIs, HTML, and CSS. esbuild bundles the Manifest V3 entry points into `dist`.

## Verify changes

```bash
npm run typecheck
npm test
npm run build
```

The suite covers alternate response validation, navigation cancellation, handoff rollback, ad-state recovery, and activity deduplication. Use `npm run dev` to watch bundle sources. Run `npm run build` after editing static popup or manifest files.

For a browser smoke check, load the unpacked build in a test profile, open a YouTube watch page, and inspect the popup after playback begins. If YouTube serves a preroll that the extension handles, compare the **Today** count, selected day, and **Recent blocks** entry. A clean load may give no new activity.

## Compatibility and privacy

- The native session switch is scoped to eligible on-demand watch pages. Playlist and timestamped links and live video keep their normal player path.
- YouTube can change player internals or withhold a usable candidate. The extension can fall back to ad completion, so startup delay varies.
- Activity history begins when a profile runs this build. The activity schema stores block kinds, timestamps, and aggregate counts in that profile.
- Startup diagnostics are per tab. Export the JSON from **Settings & diagnostics** for playback troubleshooting.
