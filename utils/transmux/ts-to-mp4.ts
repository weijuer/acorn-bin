import { buildMp4FromTracks, isMpegTs, type Mp4Sample, type Mp4Track } from '../muxer.ts';
import type { Transmuxer } from './types.ts';

const TS_PACKET_SIZE = 188;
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

function readPtsOrDts(u8: Uint8Array, off: number): number {
  const b0 = u8[off];
  const b1 = u8[off + 1];
  const b2 = u8[off + 2];
  const b3 = u8[off + 3];
  const b4 = u8[off + 4];
  return (
    ((b0 & 0x0e) * 536870912) +
    ((b1 << 22) >>> 0) +
    (((b2 & 0xfe) << 14) >>> 0) +
    ((b3 << 7) >>> 0) +
    (b4 >>> 1)
  );
}

/** Minimal Annex-B NAL unit splitter (handles 00 00 01 and 00 00 00 01). */
function splitAnnexB(data: Uint8Array): Uint8Array[] {
  const nals: Uint8Array[] = [];
  const len = data.length;
  let i = 0;
  let nalStart = -1;

  while (i + 3 <= len) {
    let scLen = 0;
    if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1) {
      scLen = 3;
    } else if (i + 4 <= len && data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 0 && data[i + 3] === 1) {
      scLen = 4;
    }
    if (scLen > 0) {
      if (nalStart >= 0 && i > nalStart) {
        nals.push(data.subarray(nalStart, i));
      }
      nalStart = i + scLen;
      i += scLen;
    } else {
      i++;
    }
  }
  if (nalStart >= 0 && nalStart < len) {
    nals.push(data.subarray(nalStart, len));
  }
  return nals;
}

/** Remove H.264 emulation prevention bytes (00 00 03 -> 00 00). */
function stripRbsp(nal: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < nal.length; i++) {
    if (i >= 2 && nal[i] === 0x03 && nal[i - 1] === 0x00 && nal[i - 2] === 0x00) {
      continue;
    }
    out.push(nal[i]);
  }
  return new Uint8Array(out);
}

class BitReader {
  private bitPos = 0;
  private bytes: Uint8Array;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }
  readBit(): number {
    if (this.bitPos >= this.bytes.length * 8) return 0;
    const b = (this.bytes[this.bitPos >>> 3] >>> (7 - (this.bitPos & 7))) & 1;
    this.bitPos++;
    return b;
  }
  readBits(n: number): number {
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | this.readBit();
    return v >>> 0;
  }
  readUE(): number {
    let zeros = 0;
    while (this.readBit() === 0 && zeros < 32) zeros++;
    return (1 << zeros) - 1 + this.readBits(zeros);
  }
  readSE(): number {
    const ue = this.readUE();
    return ue & 1 ? (ue + 1) >>> 1 : -(ue >>> 1);
  }
}

function parseSpsDimensions(sps: Uint8Array): { width: number; height: number } {
  try {
    const rbsp = stripRbsp(sps.subarray(1));
    const br = new BitReader(rbsp);
    const profileIdc = br.readBits(8);
    br.readBits(8); // constraint flags
    br.readBits(8); // level_idc
    br.readUE(); // seq_parameter_set_id

    let chromaFormatIdc = 1;
    if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profileIdc)) {
      chromaFormatIdc = br.readUE();
      if (chromaFormatIdc === 3) br.readBit();
      br.readUE(); // bit_depth_luma_minus8
      br.readUE(); // bit_depth_chroma_minus8
      br.readBit(); // qpprime_y_zero_transform_bypass_flag
      if (br.readBit()) {
        const count = chromaFormatIdc !== 3 ? 8 : 12;
        for (let i = 0; i < count; i++) {
          if (br.readBit()) {
            const size = i < 6 ? 16 : 64;
            let lastScale = 8;
            let nextScale = 8;
            for (let j = 0; j < size; j++) {
              if (nextScale !== 0) {
                nextScale = (lastScale + br.readSE() + 256) % 256;
              }
              lastScale = nextScale === 0 ? lastScale : nextScale;
            }
          }
        }
      }
    }

    br.readUE(); // log2_max_frame_num_minus4
    const picOrderCntType = br.readUE();
    if (picOrderCntType === 0) {
      br.readUE();
    } else if (picOrderCntType === 1) {
      br.readBit();
      br.readSE();
      br.readSE();
      const numRef = br.readUE();
      for (let i = 0; i < numRef; i++) br.readSE();
    }
    br.readUE(); // max_num_ref_frames
    br.readBit(); // gaps_in_frame_num_value_allowed_flag
    const picWidthInMbs = br.readUE() + 1;
    const picHeightInMapUnits = br.readUE() + 1;
    const frameMbsOnly = br.readBit();
    if (!frameMbsOnly) br.readBit();
    br.readBit(); // direct_8x8_inference_flag

    let cropLeft = 0;
    let cropRight = 0;
    let cropTop = 0;
    let cropBottom = 0;
    if (br.readBit()) {
      cropLeft = br.readUE();
      cropRight = br.readUE();
      cropTop = br.readUE();
      cropBottom = br.readUE();
    }

    const cropUnitX = chromaFormatIdc === 0 ? 1 : chromaFormatIdc === 3 ? 1 : 2;
    const cropUnitY = (chromaFormatIdc === 0 ? 1 : chromaFormatIdc === 1 ? 2 : 1) * (2 - frameMbsOnly);
    const width = picWidthInMbs * 16 - (cropLeft + cropRight) * cropUnitX;
    const height = (2 - frameMbsOnly) * picHeightInMapUnits * 16 - (cropTop + cropBottom) * cropUnitY;
    return {
      width: width > 0 ? width : 0,
      height: height > 0 ? height : 0
    };
  } catch {
    return { width: 0, height: 0 };
  }
}

function buildAvc1StsdEntry(sps: Uint8Array, pps: Uint8Array, width: number, height: number): Uint8Array {
  const avcC = makeBox(
    'avcC',
    new Uint8Array([
      1,
      sps[1] || 0x42,
      sps[2] || 0xc0,
      sps[3] || 0x1e,
      0xff,
      0xe1,
      ...u16(sps.length)
    ]),
    sps,
    new Uint8Array([1, ...u16(pps.length)]),
    pps
  );

  const body = new Uint8Array(78);
  body.set(u16(1), 6); // data_reference_index = 1
  body.set(u16(width), 24);
  body.set(u16(height), 26);
  body.set(u32(0x00480000), 28); // horizresolution 72dpi
  body.set(u32(0x00480000), 32); // vertresolution 72dpi
  body.set(u16(1), 40); // frame_count
  body.set(u16(0x0018), 74); // depth
  body.set(u16(0xffff), 76); // pre_defined = -1

  return makeBox('avc1', body, avcC);
}

function buildMp4aStsdEntry(sampleRate: number, channels: number, asc: Uint8Array): Uint8Array {
  const decSpecificInfo = new Uint8Array([0x05, asc.length, ...asc]);
  const decConfigLen = 13 + decSpecificInfo.length;
  const decConfig = new Uint8Array([
    0x04, decConfigLen,
    0x40, // MPEG-4 Audio
    0x15, // audio stream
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
  body.set(u16(1), 6); // data_reference_index = 1
  body.set(u16(channels || 2), 16);
  body.set(u16(16), 18); // sampleSize
  body.set(u32((sampleRate << 16) >>> 0), 24);

  return makeBox('mp4a', body, esds);
}

interface PesPacket {
  pts: number;
  dts: number;
  payload: Uint8Array;
}

function parsePes(raw: Uint8Array): PesPacket | null {
  if (raw.length < 9 || raw[0] !== 0 || raw[1] !== 0 || raw[2] !== 1) return null;
  const flags = raw[7];
  const headerLen = raw[8];
  const payloadStart = 9 + headerLen;
  if (payloadStart >= raw.length) return null;
  let pts = 0;
  let dts = 0;
  if ((flags & 0xc0) === 0xc0 && headerLen >= 10) {
    pts = readPtsOrDts(raw, 9);
    dts = readPtsOrDts(raw, 14);
  } else if ((flags & 0x80) === 0x80 && headerLen >= 5) {
    pts = readPtsOrDts(raw, 9);
    dts = pts;
  }
  return { pts, dts, payload: raw.subarray(payloadStart) };
}

function findSyncOffset(bytes: Uint8Array, from = 0): number {
  const maxScan = Math.min(bytes.length - TS_PACKET_SIZE * 2, from + TS_PACKET_SIZE * 10);
  for (let i = from; i <= maxScan; i++) {
    if (
      bytes[i] === 0x47 &&
      bytes[i + TS_PACKET_SIZE] === 0x47 &&
      bytes[i + TS_PACKET_SIZE * 2] === 0x47
    ) {
      return i;
    }
  }
  return from < bytes.length && bytes[from] === 0x47 ? from : -1;
}

function computeMedianDuration(deltas: number[], fallback = 3000): number {
  const valid = deltas.filter((d) => d > 0 && d < VIDEO_TIMESCALE * 0.5).sort((a, b) => a - b);
  if (valid.length === 0) return fallback;
  return valid[Math.floor(valid.length / 2)];
}

export function transmuxTsToMp4(bytes: Uint8Array, onStatus?: (status: string) => void): Blob {
  onStatus?.('正在解析 TS 流结构...');
  const startOffset = findSyncOffset(bytes, 0);
  if (startOffset < 0) {
    throw new Error('不是有效的 MPEG-TS 数据');
  }

  let pmtPid = -1;
  let videoPid = -1;
  let audioPid = -1;
  const pesChunks = new Map<number, Uint8Array[]>();
  const videoPes: PesPacket[] = [];
  const audioPes: PesPacket[] = [];

  const flushPid = (pid: number) => {
    const parts = pesChunks.get(pid);
    if (!parts || parts.length === 0) return;
    pesChunks.set(pid, []);
    const pes = parsePes(concatBytes(parts));
    if (!pes) return;
    if (pid === videoPid) videoPes.push(pes);
    else if (pid === audioPid) audioPes.push(pes);
  };

  let off = startOffset;
  while (off + TS_PACKET_SIZE <= bytes.length) {
    if (bytes[off] !== 0x47) {
      const resynced = findSyncOffset(bytes, off + 1);
      if (resynced < 0) break;
      off = resynced;
      continue;
    }
    const pusi = (bytes[off + 1] & 0x40) !== 0;
    const pid = ((bytes[off + 1] & 0x1f) << 8) | bytes[off + 2];
    const afc = (bytes[off + 3] >>> 4) & 0x03;
    const pktEnd = off + TS_PACKET_SIZE;
    off = pktEnd;
    if (afc === 0 || afc === 2) continue;

    let pOff = pktEnd - TS_PACKET_SIZE + 4;
    if (afc === 3) {
      const afLen = bytes[pOff];
      pOff += 1 + afLen;
    }
    if (pOff >= pktEnd) continue;
    const payload = bytes.subarray(pOff, pktEnd);

    if (pid === 0) {
      const ptr = pusi ? payload[0] + 1 : 0;
      const tbl = payload.subarray(ptr);
      if (tbl.length >= 12 && tbl[0] === 0x00) {
        const secLen = ((tbl[1] & 0x0f) << 8) | tbl[2];
        const end = Math.min(tbl.length, 3 + secLen - 4);
        for (let i = 8; i + 4 <= end; i += 4) {
          const progNum = (tbl[i] << 8) | tbl[i + 1];
          const p = ((tbl[i + 2] & 0x1f) << 8) | tbl[i + 3];
          if (progNum !== 0) {
            pmtPid = p;
            break;
          }
        }
      }
      continue;
    }

    if (pid === pmtPid && pmtPid > 0) {
      const ptr = pusi ? payload[0] + 1 : 0;
      const tbl = payload.subarray(ptr);
      if (tbl.length >= 12 && tbl[0] === 0x02) {
        const secLen = ((tbl[1] & 0x0f) << 8) | tbl[2];
        const progInfoLen = ((tbl[10] & 0x0f) << 8) | tbl[11];
        const end = Math.min(tbl.length, 3 + secLen - 4);
        for (let i = 12 + progInfoLen; i + 5 <= end; ) {
          const streamType = tbl[i];
          const elemPid = ((tbl[i + 1] & 0x1f) << 8) | tbl[i + 2];
          const esInfoLen = ((tbl[i + 3] & 0x0f) << 8) | tbl[i + 4];
          if (streamType === 0x1b && videoPid < 0) videoPid = elemPid; // H.264
          if (streamType === 0x0f && audioPid < 0) audioPid = elemPid; // AAC ADTS
          i += 5 + esInfoLen;
        }
      }
      continue;
    }

    if (pid === videoPid || pid === audioPid) {
      if (pusi) flushPid(pid);
      let arr = pesChunks.get(pid);
      if (!arr) {
        arr = [];
        pesChunks.set(pid, arr);
      }
      arr.push(payload);
    }
  }
  if (videoPid >= 0) flushPid(videoPid);
  if (audioPid >= 0) flushPid(audioPid);

  if (videoPes.length === 0) {
    throw new Error('未检测到 H.264 视频轨道，暂无法无损转封装为 MP4');
  }

  onStatus?.('正在重组 H.264 视频轨道...');
  let sps: Uint8Array | null = null;
  let pps: Uint8Array | null = null;
  const videoSamples: Mp4Sample[] = [];
  const rawVideoDts: number[] = [];
  const rawVideoPts: number[] = [];
  const isSyntheticSplit: boolean[] = [];

  for (const pes of videoPes) {
    const nals = splitAnnexB(pes.payload);
    let currentFrameParts: Uint8Array[] = [];
    let currentIsSync = false;
    let currentHasVcl = false;
    let framesInPes = 0;

    const pushFrame = () => {
      if (!currentHasVcl || currentFrameParts.length === 0) {
        currentFrameParts = [];
        currentIsSync = false;
        currentHasVcl = false;
        return;
      }
      videoSamples.push({
        data: concatBytes(currentFrameParts),
        duration: 3000,
        ctsOffset: 0,
        isSync: currentIsSync
      });
      rawVideoDts.push(pes.dts);
      rawVideoPts.push(pes.pts);
      isSyntheticSplit.push(framesInPes > 0);
      framesInPes++;
      currentFrameParts = [];
      currentIsSync = false;
      currentHasVcl = false;
    };

    for (const nal of nals) {
      if (nal.length === 0) continue;
      const nalType = nal[0] & 0x1f;
      if (nalType === 7) {
        if (!sps) sps = new Uint8Array(nal);
      } else if (nalType === 8) {
        if (!pps) pps = new Uint8Array(nal);
      } else if (nalType === 9) {
        // AUD marks the start of a new access unit (frame)
        pushFrame();
      } else {
        if (nalType === 5) currentIsSync = true;
        if (nalType >= 1 && nalType <= 5) currentHasVcl = true;
        currentFrameParts.push(new Uint8Array(u32(nal.length)));
        currentFrameParts.push(nal);
      }
    }
    pushFrame();
  }

  if (!sps || !pps || videoSamples.length === 0) {
    throw new Error('未解析到 SPS/PPS 参数，无法生成 MP4');
  }

  // Compute robust median frame duration from real DTS deltas (handles 24/25/30/50/60fps & drops outliers)
  const rawDeltas: number[] = [];
  for (let i = 0; i + 1 < videoSamples.length; i++) {
    if (!isSyntheticSplit[i + 1]) {
      rawDeltas.push(rawVideoDts[i + 1] - rawVideoDts[i]);
    }
  }
  const medianDur = computeMedianDuration(rawDeltas, 3000);

  // Compute sample durations & signed CTS offsets (ctts v1 supports negative offsets for B-frames)
  for (let i = 0; i < videoSamples.length; i++) {
    if (i + 1 < videoSamples.length && !isSyntheticSplit[i + 1]) {
      const delta = rawVideoDts[i + 1] - rawVideoDts[i];
      videoSamples[i].duration = delta > 0 && delta < VIDEO_TIMESCALE * 0.5 ? delta : medianDur;
    } else {
      videoSamples[i].duration = medianDur;
    }
    if (!isSyntheticSplit[i]) {
      const cts = rawVideoPts[i] - rawVideoDts[i];
      videoSamples[i].ctsOffset = Math.abs(cts) < VIDEO_TIMESCALE ? cts : 0;
    }
  }

  const dims = parseSpsDimensions(sps);
  const videoTrack: Mp4Track = {
    trackId: 1,
    kind: 'video',
    timescale: VIDEO_TIMESCALE,
    width: dims.width || 1280,
    height: dims.height || 720,
    stsdEntry: buildAvc1StsdEntry(sps, pps, dims.width || 1280, dims.height || 720),
    samples: videoSamples
  };

  const tracks: Mp4Track[] = [videoTrack];

  // Parse AAC ADTS audio track if present
  if (audioPes.length > 0) {
    onStatus?.('正在重组 AAC 音频轨道...');
    const audioSamples: Mp4Sample[] = [];
    let sampleRate = 44100;
    let channels = 2;
    let asc: Uint8Array | null = null;

    for (const pes of audioPes) {
      const data = pes.payload;
      let p = 0;
      while (p + 7 <= data.length) {
        if (data[p] !== 0xff || (data[p + 1] & 0xf0) !== 0xf0) {
          p++;
          continue;
        }
        const protectionAbsent = data[p + 1] & 0x01;
        const headerLen = protectionAbsent ? 7 : 9;
        const profile = ((data[p + 2] >>> 6) & 0x03) + 1;
        const srIdx = (data[p + 2] >>> 2) & 0x0f;
        const ch = ((data[p + 2] & 0x01) << 2) | ((data[p + 3] >>> 6) & 0x03);
        const frameLen =
          ((data[p + 3] & 0x03) << 11) | (data[p + 4] << 3) | ((data[p + 5] >>> 5) & 0x07);
        if (frameLen < headerLen || p + frameLen > data.length) break;

        if (!asc) {
          sampleRate = AAC_SAMPLE_RATES[srIdx] || 44100;
          channels = ch || 2;
          asc = new Uint8Array([
            ((profile << 3) | (srIdx >>> 1)) & 0xff,
            (((srIdx & 1) << 7) | (channels << 3)) & 0xff
          ]);
        }
        audioSamples.push({
          data: new Uint8Array(data.subarray(p + headerLen, p + frameLen)),
          duration: 1024,
          ctsOffset: 0,
          isSync: true
        });
        p += frameLen;
      }
    }

    if (audioSamples.length > 0 && asc) {
      tracks.push({
        trackId: 2,
        kind: 'audio',
        timescale: sampleRate,
        width: 0,
        height: 0,
        stsdEntry: buildMp4aStsdEntry(sampleRate, channels, asc),
        samples: audioSamples
      });
    }
  }

  onStatus?.('正在封装生成 MP4...');
  return buildMp4FromTracks(tracks);
}

export const tsToMp4Transmuxer: Transmuxer = {
  id: 'mpeg-ts',
  canHandle: isMpegTs,
  transmuxToMp4: transmuxTsToMp4
};
