import type { PlatformAdapter } from './types';

export const YT_AUDIO_ITAGS = new Set([
  '139', '140', '141', '171', '172', '249', '250', '251', '256', '258', '327', '328', '338', '380', '599', '600'
]);

export const youtubeAdapter: PlatformAdapter = {
  id: 'youtube',
  matchHost: (host) => /(?:^|\.)(?:youtube\.com|youtu\.be|googlevideo\.com)$/i.test(host),
  isAudioUrl: (_rawUrl, mime = '', itag = '') =>
    mime.startsWith('audio/') || YT_AUDIO_ITAGS.has(itag)
};
