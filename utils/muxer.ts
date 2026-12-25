// Pure-JS ISO-BMFF (MP4/M4S) Demuxer + MP4 Muxer + WebCodecs Audio Transcoder

export interface Mp4Sample {
  data: Uint8Array;
  duration: number;
  ctsOffset: number;
  isSync: boolean;
}

export interface Mp4Track {
  trackId: number;
  kind: 'video' | 'audio';
  timescale: number;
  width: number;
  height: number;
  stsdEntry: Uint8Array;
  samples: Mp4Sample[];
}

interface BoxInfo {
  type: string;
  start: number;
  headerEnd: number;
  end: number;
  size: number;
}

function readU32(u8: Uint8Array, off: number): number {
  return ((u8[off] << 24) | (u8[off + 1] << 16) | (u8[off + 2] << 8) | u8[off + 3]) >>> 0;
}

function readI32(u8: Uint8Array, off: number): number {
  return (u8[off] << 24) | (u8[off + 1] << 16) | (u8[off + 2] << 8) | u8[off + 3];
}

function readU64(u8: Uint8Array, off: number): number {
  return readU32(u8, off) * 4294967296 + readU32(u8, off + 4);
}

function readType(u8: Uint8Array, off: number): string {
  return String.fromCharCode(u8[off], u8[off + 1], u8[off + 2], u8[off + 3]);
}

function writeU32(val: number): number[] {
  return [(val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff];
}

function writeU16(val: number): number[] {
  return [(val >>> 8) & 0xff, val & 0xff];
}

function strBytes(s: string): number[] {
  const arr: number[] = [];
  for (let i = 0; i < s.length; i++) arr.push(s.charCodeAt(i) & 0xff);
  return arr;
}

function makeBox(type: string, ...parts: Uint8Array[]): Uint8Array {
  let total = 8;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  out.set(writeU32(total).concat(strBytes(type)), 0);
  let pos = 8;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function makeFullBox(type: string, version: number, flags: number, ...parts: Uint8Array[]): Uint8Array {
  const vf = new Uint8Array([version & 0xff, (flags >>> 16) & 0xff, (flags >>> 8) & 0xff, flags & 0xff]);
  return makeBox(type, vf, ...parts);
}

export function isIsoBmff(u8: Uint8Array): boolean {
  if (!u8 || u8.length < 12) return false;
  const t = readType(u8, 4);
  return t === 'ftyp' || t === 'styp' || t === 'moov' || t === 'moof' || t === 'sidx';
}

export function isMpegTs(u8: Uint8Array): boolean {
  if (!u8 || u8.length < 376) return false;
  return u8[0] === 0x47 && u8[188] === 0x47;
}

function iterBoxes(u8: Uint8Array, start: number, end: number): BoxInfo[] {
  const boxes: BoxInfo[] = [];
  let pos = start;
  while (pos + 8 <= end) {
    let size = readU32(u8, pos);
    const type = readType(u8, pos + 4);
    let hdrSize = 8;
    if (size === 1 && pos + 16 <= end) {
      size = readU64(u8, pos + 8);
      hdrSize = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < hdrSize || pos + size > end) break;
    boxes.push({ type, start: pos, headerEnd: pos + hdrSize, end: pos + size, size });
    pos += size;
  }
  return boxes;
}

function findBox(boxes: BoxInfo[], type: string): BoxInfo | undefined {
  return boxes.find((b) => b.type === type);
}

export function parseIsoBmffTracks(u8: Uint8Array): Mp4Track[] {
  const top = iterBoxes(u8, 0, u8.length);
  const moov = findBox(top, 'moov');
  if (!moov) throw new Error('未找到 MP4 moov 元数据盒');

  const moovChildren = iterBoxes(u8, moov.headerEnd, moov.end);
  const mvex = findBox(moovChildren, 'mvex');
  const trexDefaults = new Map<number, { sampleDescIndex: number; duration: number; size: number; flags: number }>();
  if (mvex) {
    for (const b of iterBoxes(u8, mvex.headerEnd, mvex.end)) {
      if (b.type === 'trex') {
        const p = b.headerEnd;
        const trackId = readU32(u8, p + 4);
        trexDefaults.set(trackId, {
          sampleDescIndex: readU32(u8, p + 8),
          duration: readU32(u8, p + 12),
          size: readU32(u8, p + 16),
          flags: readU32(u8, p + 20)
        });
      }
    }
  }

  const tracks = new Map<number, Mp4Track>();

  for (const trak of moovChildren.filter((b) => b.type === 'trak')) {
    const trakChildren = iterBoxes(u8, trak.headerEnd, trak.end);
    const tkhd = findBox(trakChildren, 'tkhd');
    const mdia = findBox(trakChildren, 'mdia');
    if (!tkhd || !mdia) continue;

    const tkhdVer = u8[tkhd.headerEnd];
    const trackId = readU32(u8, tkhd.headerEnd + (tkhdVer === 1 ? 20 : 12));
    const width = readU32(u8, tkhd.end - 8) >>> 16;
    const height = readU32(u8, tkhd.end - 4) >>> 16;

    const mdiaChildren = iterBoxes(u8, mdia.headerEnd, mdia.end);
    const mdhd = findBox(mdiaChildren, 'mdhd');
    const hdlr = findBox(mdiaChildren, 'hdlr');
    const minf = findBox(mdiaChildren, 'minf');
    if (!mdhd || !hdlr || !minf) continue;

    const mdhdVer = u8[mdhd.headerEnd];
    const timescale = readU32(u8, mdhd.headerEnd + (mdhdVer === 1 ? 20 : 12)) || 90000;
    const handlerType = readType(u8, hdlr.headerEnd + 8);
    if (handlerType !== 'vide' && handlerType !== 'soun') continue;

    const minfChildren = iterBoxes(u8, minf.headerEnd, minf.end);
    const stbl = findBox(minfChildren, 'stbl');
    if (!stbl) continue;
    const stblChildren = iterBoxes(u8, stbl.headerEnd, stbl.end);
    const stsd = findBox(stblChildren, 'stsd');
    if (!stsd) continue;

    const entryCount = readU32(u8, stsd.headerEnd + 4);
    if (entryCount < 1) continue;
    const entryStart = stsd.headerEnd + 8;
    const entrySize = readU32(u8, entryStart);
    const stsdEntry = u8.slice(entryStart, entryStart + entrySize);

    const track: Mp4Track = {
      trackId,
      kind: handlerType === 'vide' ? 'video' : 'audio',
      timescale,
      width,
      height,
      stsdEntry,
      samples: []
    };

    const stsz = findBox(stblChildren, 'stsz');
    const stts = findBox(stblChildren, 'stts');
    const stsc = findBox(stblChildren, 'stsc');
    const stco = findBox(stblChildren, 'stco');
    const co64 = findBox(stblChildren, 'co64');
    const stss = findBox(stblChildren, 'stss');
    const ctts = findBox(stblChildren, 'ctts');

    const sampleCount = stsz ? readU32(u8, stsz.headerEnd + 8) : 0;
    if (sampleCount > 0 && stts && stsc && (stco || co64)) {
      const uniformSize = readU32(u8, stsz!.headerEnd + 4);
      const sizes = new Uint32Array(sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        sizes[i] = uniformSize || readU32(u8, stsz!.headerEnd + 12 + i * 4);
      }

      const durations = new Uint32Array(sampleCount);
      const sttsCount = readU32(u8, stts.headerEnd + 4);
      let sIdx = 0;
      for (let i = 0; i < sttsCount && sIdx < sampleCount; i++) {
        const cnt = readU32(u8, stts.headerEnd + 8 + i * 8);
        const dur = readU32(u8, stts.headerEnd + 12 + i * 8);
        for (let k = 0; k < cnt && sIdx < sampleCount; k++) {
          durations[sIdx++] = dur;
        }
      }

      const ctsOffsets = new Int32Array(sampleCount);
      if (ctts) {
        const cttsCount = readU32(u8, ctts.headerEnd + 4);
        let cIdx = 0;
        for (let i = 0; i < cttsCount && cIdx < sampleCount; i++) {
          const cnt = readU32(u8, ctts.headerEnd + 8 + i * 8);
          const off = readI32(u8, ctts.headerEnd + 12 + i * 8);
          for (let k = 0; k < cnt && cIdx < sampleCount; k++) {
            ctsOffsets[cIdx++] = off;
          }
        }
      }

      const syncSet = new Set<number>();
      if (stss) {
        const stssCount = readU32(u8, stss.headerEnd + 4);
        for (let i = 0; i < stssCount; i++) {
          syncSet.add(readU32(u8, stss.headerEnd + 8 + i * 4) - 1);
        }
      }

      const chunkOffsets: number[] = [];
      if (stco) {
        const cnt = readU32(u8, stco.headerEnd + 4);
        for (let i = 0; i < cnt; i++) chunkOffsets.push(readU32(u8, stco.headerEnd + 8 + i * 4));
      } else if (co64) {
        const cnt = readU32(u8, co64.headerEnd + 4);
        for (let i = 0; i < cnt; i++) chunkOffsets.push(readU64(u8, co64.headerEnd + 8 + i * 8));
      }

      const stscEntries: Array<{ firstChunk: number; samplesPerChunk: number }> = [];
      const stscCount = readU32(u8, stsc.headerEnd + 4);
      for (let i = 0; i < stscCount; i++) {
        stscEntries.push({
          firstChunk: readU32(u8, stsc.headerEnd + 8 + i * 12),
          samplesPerChunk: readU32(u8, stsc.headerEnd + 12 + i * 12)
        });
      }

      let samplePtr = 0;
      for (let c = 0; c < chunkOffsets.length && samplePtr < sampleCount; c++) {
        const chunkNum = c + 1;
        let spc = 1;
        for (let e = stscEntries.length - 1; e >= 0; e--) {
          if (chunkNum >= stscEntries[e].firstChunk) {
            spc = stscEntries[e].samplesPerChunk;
            break;
          }
        }
        let offset = chunkOffsets[c];
        for (let k = 0; k < spc && samplePtr < sampleCount; k++) {
          const sz = sizes[samplePtr];
          track.samples.push({
            data: u8.subarray(offset, offset + sz),
            duration: durations[samplePtr] || 1024,
            ctsOffset: ctsOffsets[samplePtr] || 0,
            isSync: !stss || syncSet.has(samplePtr)
          });
          offset += sz;
          samplePtr++;
        }
      }
    }

    tracks.set(trackId, track);
  }

  for (const moof of top.filter((b) => b.type === 'moof')) {
    for (const traf of iterBoxes(u8, moof.headerEnd, moof.end).filter((b) => b.type === 'traf')) {
      const trafChildren = iterBoxes(u8, traf.headerEnd, traf.end);
      const tfhd = findBox(trafChildren, 'tfhd');
      if (!tfhd) continue;

      const tfhdFlags = readU32(u8, tfhd.headerEnd) & 0xffffff;
      const trackId = readU32(u8, tfhd.headerEnd + 4);
      const track = tracks.get(trackId);
      if (!track) continue;

      const def = trexDefaults.get(trackId) || { duration: 1024, size: 0, flags: 0 };
      let p = tfhd.headerEnd + 8;
      let baseDataOffset = moof.start;
      if (tfhdFlags & 0x000001) {
        baseDataOffset = readU64(u8, p);
        p += 8;
      }
      if (tfhdFlags & 0x000002) p += 4;
      let defDur = def.duration;
      if (tfhdFlags & 0x000008) {
        defDur = readU32(u8, p);
        p += 4;
      }
      let defSize = def.size;
      if (tfhdFlags & 0x000010) {
        defSize = readU32(u8, p);
        p += 4;
      }
      let defFlags = def.flags;
      if (tfhdFlags & 0x000020) {
        defFlags = readU32(u8, p);
      }

      for (const trun of trafChildren.filter((b) => b.type === 'trun')) {
        const trunVer = u8[trun.headerEnd];
        const trunFlags = readU32(u8, trun.headerEnd) & 0xffffff;
        const count = readU32(u8, trun.headerEnd + 4);
        let tp = trun.headerEnd + 8;
        let dataOffset = 0;
        if (trunFlags & 0x000001) {
          dataOffset = readI32(u8, tp);
          tp += 4;
        }
        let firstSampleFlags = defFlags;
        if (trunFlags & 0x000004) {
          firstSampleFlags = readU32(u8, tp);
          tp += 4;
        }

        let curOffset = baseDataOffset + dataOffset;
        for (let i = 0; i < count; i++) {
          let dur = defDur;
          let sz = defSize;
          let sFlags = i === 0 && (trunFlags & 0x000004) ? firstSampleFlags : defFlags;
          let cts = 0;

          if (trunFlags & 0x000100) {
            dur = readU32(u8, tp);
            tp += 4;
          }
          if (trunFlags & 0x000200) {
            sz = readU32(u8, tp);
            tp += 4;
          }
          if (trunFlags & 0x000400) {
            sFlags = readU32(u8, tp);
            tp += 4;
          }
          if (trunFlags & 0x000800) {
            cts = trunVer === 0 ? readU32(u8, tp) : readI32(u8, tp);
            tp += 4;
          }

          const isSync = ((sFlags >>> 16) & 0x01) === 0;
          if (sz > 0 && curOffset + sz <= u8.length) {
            track.samples.push({
              data: u8.subarray(curOffset, curOffset + sz),
              duration: dur || 1024,
              ctsOffset: cts,
              isSync
            });
          }
          curOffset += sz;
        }
      }
    }
  }

  return Array.from(tracks.values()).filter((t) => t.samples.length > 0);
}

export function buildMp4FromTracks(tracks: Mp4Track[]): Blob {
  const movieTimescale = 1000;
  let maxMovieDuration = 0;

  let mdatSize = 8;
  for (const t of tracks) {
    for (const s of t.samples) mdatSize += s.data.length;
  }

  const trakBoxes: Uint8Array[] = [];
  let runningOffset = 0;

  for (let idx = 0; idx < tracks.length; idx++) {
    const t = tracks[idx];
    const trackId = idx + 1;
    let totalTrackDur = 0;
    for (const s of t.samples) totalTrackDur += s.duration;
    const movieDur = Math.round((totalTrackDur / t.timescale) * movieTimescale);
    if (movieDur > maxMovieDuration) maxMovieDuration = movieDur;

    const tkhdPayload = new Uint8Array(80);
    const tkhdView = new DataView(tkhdPayload.buffer);
    tkhdView.setUint32(8, trackId);
    tkhdView.setUint32(16, movieDur);
    tkhdView.setUint16(32, t.kind === 'audio' ? 0x0100 : 0);
    tkhdView.setUint32(36, 0x00010000);
    tkhdView.setUint32(52, 0x00010000);
    tkhdView.setUint32(68, 0x40000000);
    tkhdView.setUint32(72, (t.width || 0) << 16);
    tkhdView.setUint32(76, (t.height || 0) << 16);
    const tkhd = makeFullBox('tkhd', 0, 3, tkhdPayload);

    const mdhdPayload = new Uint8Array(20);
    const mdhdView = new DataView(mdhdPayload.buffer);
    mdhdView.setUint32(8, t.timescale);
    mdhdView.setUint32(12, totalTrackDur);
    mdhdView.setUint16(16, 0x55c4);
    const mdhd = makeFullBox('mdhd', 0, 0, mdhdPayload);

    const hdlr = makeFullBox(
      'hdlr',
      0,
      0,
      new Uint8Array(4),
      new Uint8Array(strBytes(t.kind === 'video' ? 'vide' : 'soun')),
      new Uint8Array(12),
      new Uint8Array(strBytes(t.kind === 'video' ? 'VideoHandler\0' : 'SoundHandler\0'))
    );

    const mediaHeader =
      t.kind === 'video'
        ? makeFullBox('vmhd', 0, 1, new Uint8Array(8))
        : makeFullBox('smhd', 0, 0, new Uint8Array(4));

    const urlBox = makeFullBox('url ', 0, 1);
    const dref = makeFullBox('dref', 0, 0, new Uint8Array(writeU32(1)), urlBox);
    const dinf = makeBox('dinf', dref);

    const stsd = makeFullBox('stsd', 0, 0, new Uint8Array(writeU32(1)), t.stsdEntry);

    const sttsRuns: Array<{ cnt: number; dur: number }> = [];
    for (const s of t.samples) {
      if (sttsRuns.length > 0 && sttsRuns[sttsRuns.length - 1].dur === s.duration) {
        sttsRuns[sttsRuns.length - 1].cnt++;
      } else {
        sttsRuns.push({ cnt: 1, dur: s.duration });
      }
    }
    const sttsBuf = new Uint8Array(4 + sttsRuns.length * 8);
    const sttsView = new DataView(sttsBuf.buffer);
    sttsView.setUint32(0, sttsRuns.length);
    sttsRuns.forEach((r, i) => {
      sttsView.setUint32(4 + i * 8, r.cnt);
      sttsView.setUint32(8 + i * 8, r.dur);
    });
    const stts = makeFullBox('stts', 0, 0, sttsBuf);

    const stscBuf = new Uint8Array(16);
    const stscView = new DataView(stscBuf.buffer);
    stscView.setUint32(0, 1);
    stscView.setUint32(4, 1);
    stscView.setUint32(8, t.samples.length);
    stscView.setUint32(12, 1);
    const stsc = makeFullBox('stsc', 0, 0, stscBuf);

    const stszBuf = new Uint8Array(8 + t.samples.length * 4);
    const stszView = new DataView(stszBuf.buffer);
    stszView.setUint32(0, 0);
    stszView.setUint32(4, t.samples.length);
    t.samples.forEach((s, i) => stszView.setUint32(8 + i * 4, s.data.length));
    const stsz = makeFullBox('stsz', 0, 0, stszBuf);

    const stcoBuf = new Uint8Array(8);
    const stcoView = new DataView(stcoBuf.buffer);
    stcoView.setUint32(0, 1);
    stcoView.setUint32(4, runningOffset);
    const stco = makeFullBox('stco', 0, 0, stcoBuf);

    for (const s of t.samples) runningOffset += s.data.length;

    const stblParts = [stsd, stts, stsc, stsz, stco];

    if (t.kind === 'video') {
      const syncIndices: number[] = [];
      t.samples.forEach((s, i) => {
        if (s.isSync) syncIndices.push(i + 1);
      });
      if (syncIndices.length > 0 && syncIndices.length < t.samples.length) {
        const stssBuf = new Uint8Array(4 + syncIndices.length * 4);
        const stssView = new DataView(stssBuf.buffer);
        stssView.setUint32(0, syncIndices.length);
        syncIndices.forEach((v, i) => stssView.setUint32(4 + i * 4, v));
        stblParts.push(makeFullBox('stss', 0, 0, stssBuf));
      }
    }

    if (t.samples.some((s) => s.ctsOffset !== 0)) {
      const cttsRuns: Array<{ cnt: number; off: number }> = [];
      for (const s of t.samples) {
        if (cttsRuns.length > 0 && cttsRuns[cttsRuns.length - 1].off === s.ctsOffset) {
          cttsRuns[cttsRuns.length - 1].cnt++;
        } else {
          cttsRuns.push({ cnt: 1, off: s.ctsOffset });
        }
      }
      const cttsBuf = new Uint8Array(4 + cttsRuns.length * 8);
      const cttsView = new DataView(cttsBuf.buffer);
      cttsView.setUint32(0, cttsRuns.length);
      cttsRuns.forEach((r, i) => {
        cttsView.setUint32(4 + i * 8, r.cnt);
        cttsView.setInt32(8 + i * 8, r.off);
      });
      stblParts.push(makeFullBox('ctts', 1, 0, cttsBuf));
    }

    const stbl = makeBox('stbl', ...stblParts);
    const minf = makeBox('minf', mediaHeader, dinf, stbl);
    const mdia = makeBox('mdia', mdhd, hdlr, minf);
    trakBoxes.push(makeBox('trak', tkhd, mdia));
  }

  const mvhdPayload = new Uint8Array(96);
  const mvhdView = new DataView(mvhdPayload.buffer);
  mvhdView.setUint32(8, movieTimescale);
  mvhdView.setUint32(12, maxMovieDuration);
  mvhdView.setUint32(16, 0x00010000);
  mvhdView.setUint16(20, 0x0100);
  mvhdView.setUint32(32, 0x00010000);
  mvhdView.setUint32(48, 0x00010000);
  mvhdView.setUint32(64, 0x40000000);
  mvhdView.setUint32(92, tracks.length + 1);
  const mvhd = makeFullBox('mvhd', 0, 0, mvhdPayload);

  const videoTrack = tracks.find((t) => t.kind === 'video');
  const rawVideoCodec = videoTrack && videoTrack.stsdEntry.length >= 8
    ? readType(videoTrack.stsdEntry, 4)
    : 'avc1';
  const compatBrand = ['vp09', 'av01', 'hvc1', 'hev1', 'avc1'].includes(rawVideoCodec)
    ? rawVideoCodec
    : 'avc1';

  const ftyp = makeBox(
    'ftyp',
    new Uint8Array(strBytes('isom')),
    new Uint8Array(writeU32(512)),
    new Uint8Array(strBytes(`isomiso2${compatBrand}mp41`))
  );

  const moov = makeBox('moov', mvhd, ...trakBoxes);
  const mdatPayloadOffset = ftyp.length + moov.length + 8;

  const patchStco = (buf: Uint8Array, start: number, end: number) => {
    for (const b of iterBoxes(buf, start, end)) {
      if (b.type === 'stco') {
        const cur = readU32(buf, b.headerEnd + 8);
        const fixed = cur + mdatPayloadOffset;
        buf[b.headerEnd + 8] = (fixed >>> 24) & 0xff;
        buf[b.headerEnd + 9] = (fixed >>> 16) & 0xff;
        buf[b.headerEnd + 10] = (fixed >>> 8) & 0xff;
        buf[b.headerEnd + 11] = fixed & 0xff;
      } else if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(b.type)) {
        patchStco(buf, b.headerEnd, b.end);
      }
    }
  };
  patchStco(moov, 8, moov.length);

  const mdatHeader = new Uint8Array(8);
  mdatHeader.set(writeU32(mdatSize), 0);
  mdatHeader.set(strBytes('mdat'), 4);

  const parts: BlobPart[] = [
    new Uint8Array(ftyp),
    new Uint8Array(moov),
    new Uint8Array(mdatHeader)
  ];
  for (const t of tracks) {
    for (const s of t.samples) parts.push(new Uint8Array(s.data));
  }
  return new Blob(parts, { type: 'video/mp4' });
}

export async function transcodeAudioToTrack(audioArrayBuffer: ArrayBuffer): Promise<Mp4Track> {
  if (typeof AudioEncoder === 'undefined') {
    throw new Error('当前浏览器不支持 WebCodecs AudioEncoder');
  }
  const ctx = new AudioContext();
  let decoded: AudioBuffer;
  try {
    decoded = await ctx.decodeAudioData(audioArrayBuffer.slice(0));
  } finally {
    await ctx.close().catch(() => {});
  }

  const sampleRate = decoded.sampleRate;
  const numberOfChannels = Math.min(2, decoded.numberOfChannels);
  let decoderConfig: Uint8Array | null = null;
  const samples: Mp4Sample[] = [];

  const encoder = new AudioEncoder({
    output: (chunk, meta) => {
      if (meta?.decoderConfig?.description && !decoderConfig) {
        decoderConfig = new Uint8Array(meta.decoderConfig.description as ArrayBuffer);
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      samples.push({ data, duration: 1024, ctsOffset: 0, isSync: true });
    },
    error: (e) => {
      throw e;
    }
  });

  encoder.configure({
    codec: 'mp4a.40.2',
    sampleRate,
    numberOfChannels,
    bitrate: 128000
  });

  const frameSize = 1024;
  const totalFrames = decoded.length;
  for (let offset = 0; offset < totalFrames; offset += frameSize) {
    const len = Math.min(frameSize, totalFrames - offset);
    const planar = new Float32Array(len * numberOfChannels);
    for (let ch = 0; ch < numberOfChannels; ch++) {
      const chData = decoded.getChannelData(ch).subarray(offset, offset + len);
      planar.set(chData, ch * len);
    }
    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate,
      numberOfFrames: len,
      numberOfChannels,
      timestamp: Math.round((offset / sampleRate) * 1_000_000),
      data: planar
    });
    encoder.encode(audioData);
    audioData.close();
  }

  await encoder.flush();
  encoder.close();

  const asc = decoderConfig || new Uint8Array([0x12, 0x10]);
  const esdsPayload = new Uint8Array([
    0x03, 19 + asc.length, 0x00, 0x01, 0x00,
    0x04, 14 + asc.length, 0x40, 0x15, 0x00, 0x00, 0x00, 0x00, 0x01, 0xf4, 0x00, 0x00, 0x01, 0xf4, 0x00,
    0x05, asc.length, ...asc,
    0x06, 0x01, 0x02
  ]);
  const esds = makeFullBox('esds', 0, 0, esdsPayload);
  const mp4aBody = new Uint8Array(20);
  const mp4aView = new DataView(mp4aBody.buffer);
  mp4aView.setUint16(8, numberOfChannels);
  mp4aView.setUint16(10, 16);
  mp4aView.setUint32(16, sampleRate << 16);
  const mp4a = makeBox('mp4a', new Uint8Array(6), new Uint8Array(writeU16(1)), mp4aBody, esds);

  return {
    trackId: 2,
    kind: 'audio',
    timescale: sampleRate,
    width: 0,
    height: 0,
    stsdEntry: mp4a,
    samples
  };
}

function buildAvc1StsdEntry(width: number, height: number, avcCData: Uint8Array): Uint8Array {
  const avcC = makeBox('avcC', avcCData);
  const entry = new Uint8Array(8 + 78 + avcC.length);
  const view = new DataView(entry.buffer);
  view.setUint32(0, entry.length);
  entry.set(strBytes('avc1'), 4);
  view.setUint16(14, 1); // data_reference_index
  view.setUint16(32, width);
  view.setUint16(34, height);
  view.setUint32(36, 0x00480000); // horizresolution 72 dpi
  view.setUint32(40, 0x00480000); // vertresolution 72 dpi
  view.setUint16(48, 1); // frame_count
  view.setUint16(82, 0x0018); // depth 24
  view.setInt16(84, -1); // pre_defined
  entry.set(avcC, 86);
  return entry;
}

export async function transcodeVideoTrackToH264(
  videoTrack: Mp4Track,
  onStatus?: (status: string) => void
): Promise<Mp4Track> {
  if (typeof VideoDecoder === 'undefined' || typeof VideoEncoder === 'undefined') {
    throw new Error('当前浏览器不支持 WebCodecs 视频转码');
  }
  const codecTag = videoTrack.stsdEntry.length >= 8 ? readType(videoTrack.stsdEntry, 4) : '';
  if (codecTag !== 'vp09' && codecTag !== 'av01') {
    return videoTrack;
  }

  // H.264 encoder requires even width/height dimensions
  const width = Math.max(2, (videoTrack.width || 1280) & ~1);
  const height = Math.max(2, (videoTrack.height || 720) & ~1);
  const timescale = videoTrack.timescale || 90000;
  const total = videoTrack.samples.length;
  if (total === 0) return videoTrack;

  const decoderCodecCandidates =
    codecTag === 'vp09'
      ? ['vp09.00.10.08', 'vp09.00.31.08', 'vp09.00.41.08', 'vp09.00.51.08']
      : ['av01.0.05M.08', 'av01.0.08M.08', 'av01.0.04M.08', 'av01.0.12M.08'];
  let decConfig: VideoDecoderConfig | null = null;
  for (const c of decoderCodecCandidates) {
    try {
      const sup = await VideoDecoder.isConfigSupported({
        codec: c,
        codedWidth: videoTrack.width || width,
        codedHeight: videoTrack.height || height
      });
      if (sup.supported && sup.config) {
        decConfig = sup.config;
        break;
      }
    } catch {
      // try next candidate
    }
  }
  if (!decConfig) throw new Error(`不支持解码 ${codecTag}`);

  const encCodecCandidates = ['avc1.4d0032', 'avc1.64002a', 'avc1.4d002a', 'avc1.42e01f', 'avc1.4d001f'];
  let encConfig: VideoEncoderConfig | null = null;
  const targetBitrate = Math.max(800_000, Math.min(8_000_000, Math.round(width * height * 2.5)));
  for (const c of encCodecCandidates) {
    try {
      const sup = await VideoEncoder.isConfigSupported({
        codec: c,
        width,
        height,
        bitrate: targetBitrate,
        framerate: 30,
        avc: { format: 'avc' }
      });
      if (sup.supported && sup.config) {
        encConfig = sup.config;
        break;
      }
    } catch {
      // try next candidate
    }
  }
  if (!encConfig) throw new Error('浏览器不支持 H.264 编码');

  const outSamples: Mp4Sample[] = [];
  let avcCBytes: Uint8Array | null = null;
  let encodeError: Error | null = null;
  let decodedCount = 0;

  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      if (!avcCBytes && meta?.decoderConfig?.description) {
        const desc = meta.decoderConfig.description;
        if (desc instanceof ArrayBuffer) {
          avcCBytes = new Uint8Array(desc);
        } else if (ArrayBuffer.isView(desc)) {
          avcCBytes = new Uint8Array(desc.buffer, desc.byteOffset, desc.byteLength);
        } else {
          avcCBytes = new Uint8Array(desc);
        }
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      const durUs = chunk.duration || 33333;
      outSamples.push({
        data,
        duration: Math.max(1, Math.round((durUs * timescale) / 1_000_000)),
        isSync: chunk.type === 'key',
        ctsOffset: 0
      });
    },
    error: (e) => {
      encodeError = e instanceof Error ? e : new Error(String(e));
    }
  });
  encoder.configure(encConfig);

  const decoder = new VideoDecoder({
    output: (frame) => {
      try {
        const isKey = decodedCount % 60 === 0;
        encoder.encode(frame, { keyFrame: isKey });
      } finally {
        frame.close();
      }
      decodedCount++;
      if (decodedCount % 15 === 0 || decodedCount === total) {
        onStatus?.(`正在转码 H.264 (${decodedCount}/${total})...`);
      }
    },
    error: (e) => {
      encodeError = e instanceof Error ? e : new Error(String(e));
    }
  });
  decoder.configure(decConfig);

  let timestamp = 0;
  for (const s of videoTrack.samples) {
    if (encodeError) break;
    const durUs = Math.max(1, Math.round((s.duration / timescale) * 1_000_000));
    const tsUs = Math.round((timestamp / timescale) * 1_000_000);
    decoder.decode(
      new EncodedVideoChunk({
        type: s.isSync ? 'key' : 'delta',
        timestamp: tsUs,
        duration: durUs,
        data: s.data
      })
    );
    timestamp += s.duration;
  }

  await decoder.flush();
  await encoder.flush();
  decoder.close();
  encoder.close();

  if (encodeError) throw encodeError;
  if (!avcCBytes || outSamples.length === 0) {
    throw new Error('H.264 转码结果为空');
  }

  return {
    trackId: videoTrack.trackId,
    kind: 'video',
    timescale,
    width,
    height,
    stsdEntry: buildAvc1StsdEntry(width, height, avcCBytes),
    samples: outSamples
  };
}

export async function muxVideoAndAudioBuffers(
  videoBuf: ArrayBuffer,
  audioBuf: ArrayBuffer,
  onStatus?: (status: string) => void,
  options?: { transcodeToH264?: boolean }
): Promise<Blob> {
  const vU8 = new Uint8Array(videoBuf);
  const aU8 = new Uint8Array(audioBuf);

  if (!isIsoBmff(vU8)) {
    throw new Error('视频流不是 MP4/M4S 格式，暂无法直接无损合流');
  }

  onStatus?.('正在解析视频轨道...');
  const vTracks = parseIsoBmffTracks(vU8);
  let videoTrack = vTracks.find((t) => t.kind === 'video');
  if (!videoTrack) {
    throw new Error('视频文件中未找到有效视频轨道');
  }

  if (options?.transcodeToH264) {
    const codecTag = videoTrack.stsdEntry.length >= 8 ? readType(videoTrack.stsdEntry, 4) : '';
    if (codecTag === 'vp09' || codecTag === 'av01') {
      try {
        videoTrack = await transcodeVideoTrackToH264(videoTrack, onStatus);
      } catch (err) {
        console.warn('VP9/AV1 -> H.264 transcode failed, keeping original codec:', err);
      }
    }
  }

  let audioTrack: Mp4Track | undefined;
  if (isIsoBmff(aU8)) {
    onStatus?.('正在解析音频轨道...');
    const aTracks = parseIsoBmffTracks(aU8);
    audioTrack = aTracks.find((t) => t.kind === 'audio');
  } else {
    onStatus?.('正在使用 WebCodecs 解码并重编码音频为 AAC...');
    audioTrack = await transcodeAudioToTrack(audioBuf);
  }

  if (!audioTrack) {
    throw new Error('音频文件中未找到有效音频轨道');
  }

  onStatus?.('正在封装合成 MP4...');
  return buildMp4FromTracks([videoTrack, audioTrack]);
}
