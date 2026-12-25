export interface PlatformAdapter {
  id: string;
  matchHost: (hostname: string) => boolean;
  /** Return true if a URL should be completely ignored (e.g. silent looping GIF MP4s). */
  shouldIgnoreUrl?: (rawUrl: string) => boolean;
  /** Return true if a DOM <video> element should be ignored for hover toolbar / capture (e.g. looping GIFs). */
  shouldIgnoreVideo?: (video: HTMLVideoElement) => boolean;
  /** Return true if a URL represents an audio-only track on this platform. */
  isAudioUrl?: (rawUrl: string, mime?: string, itag?: string) => boolean;
  /** Extract a stable asset ID used to pair separate video & audio tracks of the same media. */
  extractAssetId?: (rawUrl: string) => string;
  /** Extract resolution string (e.g. "1080x1920" or "720p") from platform metadata in the URL. */
  extractResolution?: (rawUrl: string) => string;
  /** Extract numeric media ID from a poster/thumbnail URL to link it back to real streams. */
  extractPosterMediaId?: (posterUrl: string) => string;
  /** CSS selectors for sibling cover <img> elements when the page omits `video.poster`. */
  posterSelectors?: string[];
}
