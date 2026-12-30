import { flvToMp4Transmuxer, isFlv, transmuxFlvToMp4 } from './flv-to-mp4.ts';
import { isMkvOrWebm, mkvToMp4Transmuxer } from './mkv-to-mp4.ts';
import { tsToMp4Transmuxer, transmuxTsToMp4 } from './ts-to-mp4.ts';
import type { Transmuxer } from './types.ts';

export type { Transmuxer } from './types.ts';
export { flvToMp4Transmuxer, isFlv, transmuxFlvToMp4 };
export { isMkvOrWebm, mkvToMp4Transmuxer };
export { transmuxTsToMp4, tsToMp4Transmuxer };

/**
 * Registry of lossless container transmuxers to MP4.
 * Add future adapters here without changing callers.
 */
export const TRANSMUXERS: Transmuxer[] = [
  tsToMp4Transmuxer,
  flvToMp4Transmuxer,
  mkvToMp4Transmuxer
];

export function detectTransmuxerId(bytes: Uint8Array): string | null {
  const adapter = TRANSMUXERS.find((t) => t.canHandle(bytes));
  return adapter ? adapter.id : null;
}

export function remuxToMp4(bytes: Uint8Array, onStatus?: (status: string) => void): Blob | null {
  const adapter = TRANSMUXERS.find((t) => t.canHandle(bytes));
  if (!adapter) return null;
  return adapter.transmuxToMp4(bytes, onStatus);
}
