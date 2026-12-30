import type { Transmuxer } from './types.ts';

/** Detects EBML container signature used by MKV and WebM files. */
export function isMkvOrWebm(u8: Uint8Array): boolean {
  return (
    u8.length >= 4 &&
    u8[0] === 0x1a &&
    u8[1] === 0x45 &&
    u8[2] === 0xdf &&
    u8[3] === 0xa3
  );
}

/**
 * Placeholder adapter registered in the transmux pipeline for MKV/WebM containers.
 * Throws a clear message so callers gracefully preserve the original file until
 * full EBML Cluster demuxing / WebCodecs remuxing is enabled.
 */
export const mkvToMp4Transmuxer: Transmuxer = {
  id: 'mkv-webm',
  canHandle: isMkvOrWebm,
  transmuxToMp4: () => {
    throw new Error('MKV/WebM 无损转封装暂未完全支持，已保留原格式文件');
  }
};
