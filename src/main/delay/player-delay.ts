export interface WatchPlayerResponse {
  playabilityStatus?: { status?: string };
  videoDetails?: {
    videoId?: string;
    lengthSeconds?: string;
    isLive?: boolean;
    isLiveContent?: boolean;
  };
}

export interface WatchPlayer extends HTMLElement {
  getVideoData?: () => { video_id?: string };
  getPlayerResponse?: () => WatchPlayerResponse | undefined;
  getAdState?: () => number;
  getPlayerState?: () => number;
  playVideo?: () => void;
}

export function isRequestedContent(
  player: WatchPlayer,
  video: HTMLVideoElement,
  videoId: string
): boolean {
  try {
    const details = player.getPlayerResponse?.()?.videoDetails;
    const expectedDuration = Number(details?.lengthSeconds);
    return player.getVideoData?.()?.video_id === videoId &&
      details?.videoId === videoId &&
      ((expectedDuration > 0 && Math.abs(video.duration - expectedDuration) <= 1) ||
        (details.isLive === true && video.duration > 0)) &&
      (player.getAdState === undefined || player.getAdState() === -1);
  } catch {
    return false;
  }
}

export function retryBufferedPlayback(player: WatchPlayer, video: HTMLVideoElement): void {
  // A waiting video with enough data can be nudged without resetting the session
  // or overriding a user pause. Leave native ad state and the seek position alone.
  if (video.paused || video.ended || video.seeking || video.readyState < video.HAVE_FUTURE_DATA) {
    return;
  }

  try {
    if (player.getPlayerState?.() === 3) player.playVideo?.();
  } catch {
    // The native player can finish the pending transition on its own.
  }
}
