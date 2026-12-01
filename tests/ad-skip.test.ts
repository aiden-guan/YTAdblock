import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdSkipper, collectSkipLayoutIds } from "../src/main/ad-skip";

// Trimmed from a live watch response: the media layout names the layout that
// its skip button reports, and the overlay slot shares that id.
function adResponse(skipLayoutId: string, mediaLayoutId = `media-${skipLayoutId}`) {
  return {
    videoDetails: { videoId: "content", shortDescription: "skipRequestedTrigger" },
    adSlots: [{
      adSlotRenderer: {
        fulfillmentContent: {
          fulfilledLayout: {
            playerBytesAdLayoutRenderer: {
              adLayoutMetadata: { layoutId: mediaLayoutId, layoutType: "LAYOUT_TYPE_MEDIA" },
              layoutExitSkipTriggers: [{ skipRequestedTrigger: { triggeringLayoutId: skipLayoutId } }],
              layoutExitMuteTriggers: [{ skipRequestedTrigger: { triggeringLayoutId: skipLayoutId } }]
            }
          }
        }
      }
    }]
  };
}

describe("collectSkipLayoutIds", () => {
  it("reads each ad's skip layout once from ad fields", () => {
    const response = {
      ...adResponse("skip-a"),
      adPlacements: [adResponse("skip-b").adSlots[0]],
      microformat: { skipRequestedTrigger: { triggeringLayoutId: "not-an-ad" } }
    };
    expect(collectSkipLayoutIds(response)).toEqual(["skip-a", "skip-b"]);
  });

  it("unwraps a wrapped player response and ignores malformed input", () => {
    expect(collectSkipLayoutIds({ playerResponse: adResponse("wrapped") })).toEqual(["wrapped"]);
    expect(collectSkipLayoutIds(null)).toEqual([]);
    expect(collectSkipLayoutIds([adResponse("array")])).toEqual([]);
  });
});

describe("AdSkipper", () => {
  let player: HTMLElement & { onAdUxClicked: ReturnType<typeof vi.fn>; getPlayerResponse: () => unknown };
  let skipButton: HTMLButtonElement;
  let skipper: AdSkipper;
  let activeLayout: string;

  beforeEach(() => {
    activeLayout = "skip-active";
    player = Object.assign(document.createElement("div"), {
      id: "movie_player",
      className: "ad-showing",
      onAdUxClicked: vi.fn((component: string, layoutId: string) => {
        if (component === "skip-button" && layoutId === activeLayout) player.classList.remove("ad-showing");
      }),
      getPlayerResponse: () => adResponse("skip-active")
    });
    skipButton = document.createElement("button");
    skipButton.className = "ytp-skip-ad-button";
    Object.defineProperty(skipButton, "offsetWidth", { value: 80 });
    player.appendChild(skipButton);
    document.body.appendChild(player);
    skipper = new AdSkipper(document);
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("takes an offered skip through the player's ad UX path", () => {
    expect(skipper.skipOfferedAd(1_000)).toBe(true);
    expect(player.onAdUxClicked).toHaveBeenCalledWith("skip-button", "skip-active");
    expect(player.classList.contains("ad-showing")).toBe(false);
  });

  it("does not skip before YouTube offers the skip button", () => {
    skipButton.hidden = true;
    expect(skipper.skipOfferedAd(1_000)).toBe(false);
    expect(player.onAdUxClicked).not.toHaveBeenCalled();
  });

  it("uses mid-roll layouts from later ad responses", () => {
    activeLayout = "skip-midroll";
    skipper.observeResponse({ adSlots: adResponse("skip-older").adSlots });
    skipper.observeResponse(adResponse("skip-midroll"));

    expect(skipper.skipOfferedAd(1_000)).toBe(true);
    expect(player.onAdUxClicked.mock.calls.map(([, id]) => id)).toEqual(["skip-active", "skip-midroll"]);
  });

  it("stops after the current ad so the next ad keeps its own skip offer", () => {
    skipper.observeResponse(adResponse("skip-next"));
    player.onAdUxClicked.mockImplementation((_component: string, layoutId: string) => {
      // The next ad in the break starts immediately and has not offered a skip yet.
      if (layoutId === "skip-active") skipButton.hidden = true;
    });

    expect(skipper.skipOfferedAd(1_000)).toBe(true);
    expect(player.onAdUxClicked).toHaveBeenCalledTimes(1);
  });

  it("limits repeated attempts while an unknown ad stays on screen", () => {
    activeLayout = "unknown";
    expect(skipper.skipOfferedAd(1_000)).toBe(false);
    expect(skipper.skipOfferedAd(1_100)).toBe(false);
    expect(player.onAdUxClicked).toHaveBeenCalledTimes(1);

    expect(skipper.skipOfferedAd(1_300)).toBe(false);
    expect(player.onAdUxClicked).toHaveBeenCalledTimes(2);
  });

  it("forgets mid-roll layouts on navigation", () => {
    activeLayout = "skip-midroll";
    skipper.observeResponse(adResponse("skip-midroll"));
    skipper.reset();
    expect(skipper.skipOfferedAd(1_000)).toBe(false);
  });
});
