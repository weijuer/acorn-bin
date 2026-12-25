import { buildMp4FromTracks, isIsoBmff, parseIsoBmffTracks, transcodeAudioToTrack } from '../utils/muxer';

export default defineUnlistedScript(() => {
  const win = window as unknown as {
    __mediaSnifferMSE?: {
      getPrimaryBuffers: (
        targetBlobUrl?: string
      ) => { video: { mime: string; data: Uint8Array } | null; audio: { mime: string; data: Uint8Array } | null };
    };
    __mediaSnifferExportMerged?: (
      outName: string,
      targetBlobUrl?: string
    ) => Promise<{
      ok: boolean;
      mode?: string;
      bytes?: number;
      videoDuration?: number;
      audioDuration?: number;
      error?: string;
    }>;
  };

  if (win.__mediaSnifferExportMerged) return;

  function triggerDownload(blob: Blob, filename: string) {
    const u = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = u;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(u), 30000);
  }

  win.__mediaSnifferExportMerged = async function (outName: string, targetBlobUrl = '') {
    const mse = win.__mediaSnifferMSE;
    if (!mse) return { ok: false, error: 'MSE Hook 未激活' };
    const { video, audio } = mse.getPrimaryBuffers(targetBlobUrl);
    if (!video && !audio) return { ok: false, error: '暂无缓存数据' };

    const base = (outName || 'video').replace(/\.[^.]+$/, '');

    if (video && audio && isIsoBmff(video.data)) {
      const vTracks = parseIsoBmffTracks(video.data);
      const vt = vTracks.find((t) => t.kind === 'video');
      let at = null;
      if (isIsoBmff(audio.data)) {
        const aTracks = parseIsoBmffTracks(audio.data);
        at = aTracks.find((t) => t.kind === 'audio') || null;
      } else {
        try {
          const audioBuf = audio.data.buffer.slice(
            audio.data.byteOffset,
            audio.data.byteOffset + audio.data.byteLength
          ) as ArrayBuffer;
          at = await transcodeAudioToTrack(audioBuf);
        } catch {
          // fallback below
        }
      }
      if (vt && at) {
        const vDurSec = vt.samples.reduce((acc, s) => acc + s.duration, 0) / (vt.timescale || 1);
        const aDurSec = at.samples.reduce((acc, s) => acc + s.duration, 0) / (at.timescale || 1);
        const merged = buildMp4FromTracks([vt, at]);
        triggerDownload(merged, `${base}.mp4`);
        return {
          ok: true,
          mode: 'mse-merged',
          bytes: merged.size,
          videoDuration: Math.round(vDurSec),
          audioDuration: Math.round(aDurSec)
        };
      }
    }

    if (video) {
      const ext = video.mime.includes('webm') ? 'webm' : 'mp4';
      const blob = new Blob([new Uint8Array(video.data)], { type: video.mime.split(';')[0] || 'video/mp4' });
      triggerDownload(blob, `${base}.${ext}`);
      if (audio) {
        const aExt = audio.mime.includes('webm') ? 'webm' : 'm4a';
        const aBlob = new Blob([new Uint8Array(audio.data)], { type: audio.mime.split(';')[0] || 'audio/mp4' });
        triggerDownload(aBlob, `${base}_audio.${aExt}`);
      }
      return { ok: true, mode: 'mse-single', bytes: blob.size };
    }
    if (audio) {
      const ext = audio.mime.includes('webm') ? 'webm' : 'm4a';
      const blob = new Blob([new Uint8Array(audio.data)], { type: audio.mime.split(';')[0] || 'audio/mp4' });
      triggerDownload(blob, `${base}.${ext}`);
      return { ok: true, mode: 'mse-single', bytes: blob.size };
    }
    return { ok: false, error: '无可导出轨道' };
  };
});
