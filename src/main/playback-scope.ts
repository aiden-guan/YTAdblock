export type CapturePlaybackGuard = () => (videoId?: string) => boolean;

export function getPageVideoId(location: Pick<Location, "pathname" | "search">): string | undefined {
  if (location.pathname === "/watch") {
    return new URLSearchParams(location.search).get("v") || undefined;
  }
  return /^\/shorts\/([^/]+)\/?$/.exec(location.pathname)?.[1];
}

export function getResponseVideoId(response: unknown): string | undefined {
  const data = response as {
    videoDetails?: { videoId?: unknown };
    playerResponse?: { videoDetails?: { videoId?: unknown } };
  } | null;
  const id = data?.playerResponse?.videoDetails?.videoId ?? data?.videoDetails?.videoId;
  return typeof id === "string" && id ? id : undefined;
}
