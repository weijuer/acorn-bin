import type { PlatformAdapter } from './types';

export function decodeInstagramEfg(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    if (!/(fbcdn\.net|cdninstagram\.com|instagram\.com)/i.test(u.hostname)) return '';
    const efg = u.searchParams.get('efg');
    if (!efg) return '';
    const b64 = efg.replace(/-/g, '+').replace(/_/g, '/');
    const pad = (4 - (b64.length % 4)) % 4;
    return atob(b64 + '='.repeat(pad));
  } catch {
    return '';
  }
}

export const instagramAdapter: PlatformAdapter = {
  id: 'instagram',
  matchHost: (host) => /(?:^|\.)(?:instagram\.com|cdninstagram\.com|fbcdn\.net)$/i.test(host),
  isAudioUrl: (rawUrl) => {
    try {
      const u = new URL(rawUrl);
      if (/(?:dash_audio|dash_ln_heaac|heaac|mp4a|xpv_audio|_audio\.)/i.test(u.pathname)) return true;
      const decoded = decodeInstagramEfg(rawUrl);
      if (
        decoded &&
        /(?:dash_audio|dash_ln_heaac|heaac|mp4a|audio_only|vencode_tag[^"]*(?:audio|aac|heaac))/i.test(
          decoded
        )
      ) {
        return true;
      }
    } catch {
      // ignore invalid URL
    }
    return false;
  },
  extractAssetId: (rawUrl) => {
    const decoded = decodeInstagramEfg(rawUrl);
    if (!decoded) return '';
    const m = decoded.match(/"xpv_asset_id"\s*:\s*(\d+)/);
    return m ? m[1] : '';
  },
  extractResolution: (rawUrl) => {
    const efg = decodeInstagramEfg(rawUrl);
    if (!efg) return '';
    const wh = efg.match(/"width"\s*:\s*(\d{3,4})[\s\S]{0,80}?"height"\s*:\s*(\d{3,4})/);
    if (wh) return `${wh[1]}x${wh[2]}`;
    const hw = efg.match(/"height"\s*:\s*(\d{3,4})[\s\S]{0,80}?"width"\s*:\s*(\d{3,4})/);
    if (hw) return `${hw[2]}x${hw[1]}`;
    const tagMatch = efg.match(/"vencode_tag"\s*:\s*"([^"]+)"/);
    if (tagMatch) {
      const p = tagMatch[1].match(/(?:^|[_.-])(2160|1440|1080|720|540|480|360|270|240)p?(?:[_.-]|$)/i);
      if (p) return `${p[1]}p`;
    }
    const qualMatch = efg.match(/(?:^|[_."-])(2160|1440|1080|720|540|480|360|270|240)p(?:[_."'-]|$)/i);
    return qualMatch ? `${qualMatch[1]}p` : '';
  },
  posterSelectors: [
    'img[src*="cdninstagram.com"]',
    'img[src*="fbcdn.net"]'
  ]
};
