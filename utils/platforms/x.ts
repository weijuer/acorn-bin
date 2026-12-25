import type { PlatformAdapter } from './types';

export const xAdapter: PlatformAdapter = {
  id: 'x',
  matchHost: (host) => /(?:^|\.)(?:x\.com|twitter\.com|twimg\.com)$/i.test(host),
  shouldIgnoreUrl: (rawUrl) => /\/tweet_video\//i.test(rawUrl),
  extractPosterMediaId: (posterUrl) => {
    const m = posterUrl.match(/\/(?:amplify_video_thumb|ext_tw_video_thumb)\/(\d{6,})/);
    return m ? m[1] : '';
  },
  posterSelectors: [
    'img[src*="amplify_video_thumb"]',
    'img[src*="ext_tw_video_thumb"]',
    'img[src*="video_thumb"]'
  ]
};
