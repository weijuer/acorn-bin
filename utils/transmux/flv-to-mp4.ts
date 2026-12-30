import { buildMp4FromTracks, type Mp4Sample, type Mp4Track } from '../muxer.ts';
import type { Transmuxer } from './types.ts';

const VIDEO_TIMESCALE = 90000;
const AAC_SAMPLE_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350
];

function u16(v: number): number[] {
  return [(v >>> 8) & 0xff, v & 0xff];
}

function u32(v: number): number[] {
  return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
}

function readU24(u8: Uint8Array, off: number): number {
  return ((u8[off] << 16) | (u8[off + 1] << 8) | u8[off + 2]) >>> 0;
}

function readI24(u8: Uint8Array, off: number): number {
  const v = readU24(u8, off);
  return v & 0x800000 ? v - 0x1000000 : v;
}

function readU32(u8: Uint8Array, off: number): number {
  return ((u8[off] << 24) | (u8[off + 1] << 16) | (u8[off + 2] << 8) | u8[off + 3]) >>> 0;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function makeBox(type: string, ...payloads: Uint8Array[]): Uint8Array {
  const body = concatBytes(payloads);
  const out = new Uint8Array(8 + body.length);
  out.set(u32(out.length), 0);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(body, 8);
  return out;
}

export function isFlv(u8: Uint8Array): boolean {
  return (
    u8.length >= 13 &&
    u8[0] === 0x46 && // 'F'
    u8[1] === 0x4c && // 'L'
    u8[2] === 0x56 && // 'V'
    u8[3] === 0x01
  );
}

function buildAvc1StsdFromAvcC(avcCRecord: Uint8Array, width = 1280, height = 720): Uint8Array {
  const avcC = makeBox('avcC', avcCRecord);
  const body = new Uint8Array(78);
  body.set(u16(1), 6); // data_reference_index = 1
  body.set(u16(width), 24);
  body.set(u16(height), 26);
  body.set(u32(0x00480000), 28);
  body.set(u32(0x00480000), 32);
  body.set(u16(1), 40);
  body.set(u16(0x0018), 74);
  body.set(u16(0xffff), 76);
  return makeBox('avc1', body, avcC);
}

function parseAudioSpecificConfig(asc: Uint8Array): { sampleRate: number; channels: number } {
  if (asc.length < 2) return { sampleRate: 44100, channels: 2 };
  const srIdx = ((asc[0] & 0x07) << 1) | ((asc[1] >>> 7) & 0x01);
  const ch = (asc[1] >>> 3) & 0x0f;
  return {
    sampleRate: AAC_SAMPLE_RATES[srIdx] || 44100,
    channels: ch || 2
  };
}

function buildMp4aStsdFromAsc(sampleRate: number, channels: number, asc: Uint8Array): Uint8Array {
  const decSpecificInfo = new Uint8Array([0x05, asc.length, ...asc]);
  const decConfigLen = 13 + decSpecificInfo.length;
  const decConfig = new Uint8Array([
    0x04, decConfigLen,
    0x40,
    0x15,
    0x00, 0x00, 0x00,
    ...u32(128000),
    ...u32(128000),
    ...decSpecificInfo
  ]);
  const slConfig = new Uint8Array([0x06, 0x01, 0x02]);
  const esLen = 3 + decConfig.length + slConfig.length;
  const esdsPayload = new Uint8Array([
    0, 0, 0, 0,
    0x03, esLen,
    0x00, 0x02,
    0x00,
    ...decConfig,
    ...slConfig
  ]);
  const esds = makeBox('esds', esdsPayload);
  const body = new Uint8Array(28);
  body.set(u16(1), 6);
  body.set(u16(channels || 2), 16);
  body.set(u16(16), 18);
  body.set(u32((sampleRate << 16) >>> 0), 24);
  return makeBox('mp4a', body, esds);
}

export function transmuxFlvToMp4(bytes: Uint8Array, onStatus?: (status: string) => void): Blob {
  if (!isFlv(bytes)) {
    throw new Error('不是有效的 FLV 数据');
  }
  onStatus?.('正在解析 FLV 标签...');

  const dataOffset = readU32(bytes, 5);
  let pos = dataOffset + 4; // skip PreviousTagSize0

  let avcCRecord: Uint8Array | null = null;
  let asc: Uint8Array | null = null;
  let audioSampleRate = 44100;
  let audioChannels = 2;

  const videoSamples: Mp4Sample[] = [];
  const videoDtsMs: number[] = [];
  const audioSamples: Mp4Sample[] = [];

  while (pos + 11 <= bytes.length) {
    const tagType = bytes[pos];
    const dataSize = readU24(bytes, pos + 1);
    const tsLower = readU24(bytes, pos + 4);
    const tsExt = bytes[pos + 7];
    const timestampMs = (((tsExt << 24) | tsLower) >>> 0);
    const payloadStart = pos + 11;
    const payloadEnd = payloadStart + dataSize;
    if (payloadEnd > bytes.length) break;

    const payload = bytes.subarray(payloadStart, payloadEnd);

    if (tagType === 9 && payload.length >= 5) {
      const frameType = (payload[0] >>> 4) & 0x0f;
      const codecId = payload[0] & 0x0f;
      if (codecId === 7) {
        // AVC / H.264
        const avcPacketType = payload[1];
        const compTimeMs = readI24(payload, 2);
        const body = payload.subarray(5);
        if (avcPacketType === 0 && body.length > 0) {
          avcCRecord = new Uint8Array(body);
        } else if (avcPacketType === 1 && body.length > 0) {
          videoSamples.push({
            data: new Uint8Array(body),
            duration: 3000, // refined below from DTS delta
            ctsOffset: Math.max(0, compTimeMs * 90),
            isSync: frameType === 1
          });
          videoDtsMs.push(timestampMs);
        }
      }
    } else if (tagType === 8 && payload.length >= 2) {
      const soundFormat = (payload[0] >>> 4) & 0x0f;
      if (soundFormat === 10) {
        // AAC
        const aacPacketType = payload[1];
        const body = payload.subarray(2);
        if (aacPacketType === 0 && body.length >= 2) {
          asc = new Uint8Array(body);
          const cfg = parseAudioSpecificConfig(asc);
          audioSampleRate = cfg.sampleRate;
          audioChannels = cfg.channels;
        } else if (aacPacketType === 1 && body.length > 0) {
          audioSamples.push({
            data: new Uint8Array(body),
            duration: 1024,
            ctsOffset: 0,
            isSync: true
          });
        }
      }
    }

    pos = payloadEnd + 4; // skip PreviousTagSize
  }

  if (!avcCRecord || videoSamples.length === 0) {
    throw new Error('FLV 中未检测到 H.264 (AVC) 视频轨道，暂无法无损转封装为 MP4');
  }

  for (let i = 0; i < videoSamples.length; i++) {
    if (i + 1 < videoSamples.length) {
      const deltaMs = videoDtsMs[i + 1] - videoDtsMs[i];
      if (deltaMs > 0 && deltaMs < 2000) {
        videoSamples[i].duration = deltaMs * 90;
      } else if (i > 0) {
        videoSamples[i].duration = videoSamples[i - 1].duration;
      }
    } else if (i > 0) {
      videoSamples[i].duration = videoSamples[i - 1].duration;
    }
  }

  const tracks: Mp4Track[] = [
    {
      trackId: 1,
      kind: 'video',
      timescale: VIDEO_TIMESCALE,
      width: 1280,
      height: 720,
      stsdEntry: buildAvc1StsdFromAvcC(avcCRecord, 1280, 720),
      samples: videoSamples
    }
  ];

  if (asc && audioSamples.length > 0) {
    tracks.push({
      trackId: 2,
      kind: 'audio',
      timescale: audioSampleRate,
      width: 0,
      height: 0,
      stsdEntry: buildMp4aStsdFromAsc(audioSampleRate, audioChannels, asc),
      samples: audioSamples
    });
  }

  onStatus?.('正在封装生成 MP4...');
  return buildMp4FromTracks(tracks);
}

export const flvToMp4Transmuxer: Transmuxer = {
  id: 'flv',
  canHandle: isFlv,
  transmuxToMp4: transmuxFlvToMp4
};
