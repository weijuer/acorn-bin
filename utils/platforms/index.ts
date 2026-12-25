import { instagramAdapter } from './instagram.ts';
import type { PlatformAdapter } from './types.ts';
import { xAdapter } from './x.ts';
import { youtubeAdapter } from './youtube.ts';

export const PLATFORM_ADAPTERS: PlatformAdapter[] = [
  xAdapter,
  instagramAdapter,
  youtubeAdapter
];

function getHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function getPlatformAdapter(rawUrl: string): PlatformAdapter | undefined {
  const host = getHostname(rawUrl);
  if (!host) return undefined;
  return PLATFORM_ADAPTERS.find((p) => p.matchHost(host));
}

export function shouldIgnoreByPlatform(rawUrl: string): boolean {
  return Boolean(getPlatformAdapter(rawUrl)?.shouldIgnoreUrl?.(rawUrl));
}

export function shouldIgnoreVideoByPlatform(pageUrl: string, video: HTMLVideoElement): boolean {
  return Boolean(getPlatformAdapter(pageUrl)?.shouldIgnoreVideo?.(video));
}

export function extractPosterMediaId(posterUrl: string): string {
  if (!posterUrl) return '';
  for (const adapter of PLATFORM_ADAPTERS) {
    const id = adapter.extractPosterMediaId?.(posterUrl);
    if (id) return id;
  }
  return '';
}

export function getPlatformPosterSelectors(pageUrl: string): string[] {
  const specific = getPlatformAdapter(pageUrl)?.posterSelectors;
  if (specific && specific.length > 0) return specific;
  return PLATFORM_ADAPTERS.flatMap((p) => p.posterSelectors || []);
}
