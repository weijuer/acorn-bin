import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildCurlCommand,
  classifyMedia,
  countMediaGroups,
  DEFAULT_SETTINGS,
  deduplicateBlobAgainstRealStreams,
  enforceSinglePlaying,
  extractCodecHint,
  findPairedAudioUrl,
  getBlobDuplicateKey,
  isHostIgnored,
  sanitizeFilename,
  buildUniqueMediaName,
  getMediaGroupKey,
  formatResolutionLabel,
  formatBytes,
  formatDuration,
  normalizeMediaUrl,
  extractQueryMediaMeta,
  applyFilenameTemplate,
  parseMp4Duration
} from '../utils/media.ts';
import { parseM3U8, parseTimeToSeconds, sliceSegmentsByTime } from '../utils/m3u8.ts';
import { buildMp4FromTracks, parseIsoBmffTracks, isIsoBmff } from '../utils/muxer.ts';
import { detectTransmuxerId, remuxToMp4 } from '../utils/transmux/index.ts';
import { vttToSrt } from '../utils/subtitle.ts';
import { generateQrMatrix } from '../utils/qrcode.ts';

test('classifyMedia identifies video, audio, stream, segment and rejects non-media', () => {
  assert.equal(classifyMedia('https://cdn.example.com/a.mp4', 'video/mp4').category, 'video');
  assert.equal(classifyMedia('https://cdn.example.com/a.m3u8', 'application/x-mpegURL').category, 'stream');
  assert.equal(classifyMedia('https://cdn.example.com/a.mp3', 'audio/mpeg').category, 'audio');
  assert.equal(classifyMedia('https://cdn.example.com/seg1.ts', 'video/mp2t').category, 'segment');
  assert.equal(classifyMedia('https://cdn.example.com/app.js', 'application/javascript').isMedia, false);
  assert.equal(classifyMedia('https://cdn.example.com/data.bin', 'application/octet-stream').isMedia, false);

  const ytVideoUrl = 'https://rr1---sn.googlevideo.com/videoplayback?id=abc123&itag=137&mime=video%2Fmp4&clen=52428800&range=0-65535';
  const ytAudioUrl = 'https://rr1---sn.googlevideo.com/videoplayback?id=abc123&itag=140&mime=audio%2Fmp4&clen=3145728&range=0-65535';
  const normV = normalizeMediaUrl(ytVideoUrl);
  assert.equal(normV.includes('range='), false);
  assert.equal(extractQueryMediaMeta(normV).clen, 52428800);
  assert.equal(classifyMedia(normV, 'application/octet-stream').category, 'video');
  assert.equal(classifyMedia(normalizeMediaUrl(ytAudioUrl), 'application/octet-stream').category, 'audio');
  assert.equal(getMediaGroupKey({ url: normV }), getMediaGroupKey({ url: normalizeMediaUrl(ytAudioUrl) }));
});

test('sanitizeFilename & buildUniqueMediaName handle generic and illegal names', () => {
  assert.equal(sanitizeFilename('  ..bad/file:name?.mp4  '), 'bad_file_name_.mp4');
  assert.equal(sanitizeFilename('', 'mp4').endsWith('.mp4'), true);

  const generic = buildUniqueMediaName('嵌入式视频', 'mp4');
  assert.match(generic, /^media_\d{8}_\d{6}_[a-z0-9]{4}\.mp4$/);

  const real = buildUniqueMediaName('My Awesome Video', 'mp4');
  assert.match(real, /^My_Awesome_Video_\d{8}_\d{6}_[a-z0-9]{4}\.mp4$/);
});

test('getMediaGroupKey groups same video variants and separates different files', () => {
  const v1a = { url: 'https://video.twimg.com/amplify_video/2129515119906651648/pl/avc1/720x1280/a.m3u8' };
  const v1b = { url: 'https://video.twimg.com/amplify_video/2129515119906651648/pl/XcvaYf6URjdlZJet.m3u8' };
  const v2 = { url: 'https://video.twimg.com/amplify_video/9999999999999999999/pl/other.m3u8' };

  assert.equal(getMediaGroupKey(v1a), getMediaGroupKey(v1b));
  assert.notEqual(getMediaGroupKey(v1a), getMediaGroupKey(v2));

  const mp3a = { url: 'https://www.youtube.com/s/player/abc123/no_input.mp3' };
  const mp3b = { url: 'https://www.youtube.com/s/player/abc123/failure.mp3' };
  assert.notEqual(getMediaGroupKey(mp3a), getMediaGroupKey(mp3b));
});

test('formatResolutionLabel, formatBytes, formatDuration format cleanly', () => {
  assert.equal(formatResolutionLabel('2160x3840'), '4K · 2160×3840');
  assert.equal(formatResolutionLabel('1080x1920'), '1080P · 1080×1920');
  assert.equal(formatBytes(1024 * 1024 * 2.5), '2.5 MB');
  assert.equal(formatDuration(107), '1:47');
});

test('parseM3U8 parses master playlist with EXT-X-MEDIA audio and media playlist', async () => {
  const origFetch = globalThis.fetch;
  try {
    const masterText = [
      '#EXTM3U',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Default",DEFAULT=YES,URI="audio/prog.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,AUDIO="aud"',
      'video/720p.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,AUDIO="aud"',
      'video/360p.m3u8'
    ].join('\n');

    globalThis.fetch = async () => new Response(masterText, { status: 200 });
    const master = await parseM3U8('https://cdn.example.com/hls/master.m3u8');
    assert.equal(master.type, 'master');
    assert.equal(master.variants.length, 2);
    assert.equal(master.variants[0].resolution, '1280x720');
    assert.equal(master.variants[0].audioUri, 'https://cdn.example.com/hls/audio/prog.m3u8');

    const mediaText = [
      '#EXTM3U',
      '#EXT-X-MAP:URI="init.mp4"',
      '#EXT-X-KEY:METHOD=AES-128,URI="https://cdn.example.com/key.bin"',
      '#EXTINF:3.5,',
      'seg1.m4s',
      '#EXTINF:4.0,',
      'seg2.m4s'
    ].join('\n');

    globalThis.fetch = async () => new Response(mediaText, { status: 200 });
    const media = await parseM3U8('https://cdn.example.com/hls/video/720p.m3u8');
    assert.equal(media.type, 'media');
    assert.equal(media.segments.length, 2);
    assert.equal(media.totalDuration, 7.5);
    assert.equal(media.encrypted, true);
    assert.equal(media.initMapUrl, 'https://cdn.example.com/hls/video/init.mp4');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('buildMp4FromTracks and parseIsoBmffTracks round-trip video + audio tracks', async () => {
  // Minimal avc1 & mp4a stsd entries
  const avc1Entry = new Uint8Array(86);
  new DataView(avc1Entry.buffer).setUint32(0, 86);
  avc1Entry.set([0x61, 0x76, 0x63, 0x31], 4); // 'avc1'

  const mp4aEntry = new Uint8Array(36);
  new DataView(mp4aEntry.buffer).setUint32(0, 36);
  mp4aEntry.set([0x6d, 0x70, 0x34, 0x61], 4); // 'mp4a'

  const vSamples = [
    { data: new Uint8Array([1, 2, 3, 4]), duration: 3000, ctsOffset: 0, isSync: true },
    { data: new Uint8Array([5, 6, 7, 8]), duration: 3000, ctsOffset: 0, isSync: false }
  ];
  const aSamples = [
    { data: new Uint8Array([9, 10, 11]), duration: 1024, ctsOffset: 0, isSync: true },
    { data: new Uint8Array([12, 13, 14]), duration: 1024, ctsOffset: 0, isSync: true }
  ];

  const blob = buildMp4FromTracks([
    { trackId: 1, kind: 'video', timescale: 90000, width: 1280, height: 720, stsdEntry: avc1Entry, samples: vSamples },
    { trackId: 2, kind: 'audio', timescale: 44100, width: 0, height: 0, stsdEntry: mp4aEntry, samples: aSamples }
  ]);

  const u8 = new Uint8Array(await blob.arrayBuffer());
  assert.equal(isIsoBmff(u8), true);

  const parsed = parseIsoBmffTracks(u8);
  assert.equal(parsed.length, 2);
  const vOut = parsed.find((t) => t.kind === 'video');
  const aOut = parsed.find((t) => t.kind === 'audio');
  assert.equal(vOut.samples.length, 2);
  assert.equal(aOut.samples.length, 2);
  assert.equal(vOut.width, 1280);
  assert.equal(vOut.height, 720);
  assert.deepEqual(Array.from(vOut.samples[0].data), [1, 2, 3, 4]);
  assert.deepEqual(Array.from(aOut.samples[1].data), [12, 13, 14]);
});

test('vttToSrt converts WebVTT cues and timestamps cleanly', () => {
  const vtt = [
    'WEBVTT',
    '',
    '00:01.500 --> 00:04.200 align:start',
    '<c>Hello</c> <b>World</b>',
    '',
    '01:02:03.000 --> 01:02:05.500',
    'Second line'
  ].join('\n');
  const srt = vttToSrt(vtt);
  assert.equal(srt.includes('1\n00:00:01,500 --> 00:00:04,200\nHello World'), true);
  assert.equal(srt.includes('2\n01:02:03,000 --> 01:02:05,500\nSecond line'), true);
  assert.equal(classifyMedia('https://cdn.example.com/en.vtt', 'text/vtt').category, 'subtitle');
});

test('parseTimeToSeconds, sliceSegmentsByTime, applyFilenameTemplate, and generateQrMatrix', () => {
  assert.equal(parseTimeToSeconds('1:30'), 90);
  assert.equal(parseTimeToSeconds('01:02:03'), 3723);

  const segs = [
    { index: 0, duration: 10 },
    { index: 1, duration: 10 },
    { index: 2, duration: 10 },
    { index: 3, duration: 10 }
  ];
  const sliced = sliceSegmentsByTime(segs, 12, 25);
  assert.deepEqual(sliced.segments.map((s) => s.index), [1, 2]);
  assert.equal(sliced.duration, 20);

  const templated = applyFilenameTemplate('{title}_{res}', {
    title: 'DemoClip',
    res: '1080p',
    ext: 'mp4'
  });
  assert.equal(templated, 'DemoClip_1080p.mp4');

  const qr = generateQrMatrix('https://example.com/video.mp4');
  assert.equal(qr.length >= 21, true);
  assert.equal(qr.length, qr[0].length);
  // Check top-left finder pattern corner
  assert.equal(qr[0][0], 1);
  assert.equal(qr[0][6], 1);
  assert.equal(qr[1][1], 0);
});

test('Platform compatibility: Instagram, TikTok, Xiaohongshu, X, YouTube, Movie-site disguised HLS', () => {
  // Instagram / Facebook DASH byte-range MP4
  const igUrl = 'https://scontent.cdninstagram.com/v/t50.2886-16/32145_n.mp4?bytestart=0&byteend=524287';
  const igNorm = normalizeMediaUrl(igUrl);
  assert.equal(igNorm.includes('bytestart='), false);
  assert.equal(igNorm.includes('byteend='), false);
  assert.equal(classifyMedia(igNorm, 'video/mp4').category, 'video');

  // TikTok mime_type=video_mp4 without .mp4 extension
  const ttUrl = 'https://v16-webapp-prime.tiktok.com/video/tos/useast2a/abc/?a=1988&mime_type=video_mp4';
  assert.equal(classifyMedia(ttUrl, 'application/octet-stream').category, 'video');
  assert.equal(classifyMedia(ttUrl, 'application/octet-stream').ext, 'mp4');

  // Xiaohongshu direct MP4 CDN
  const xhsUrl = 'https://sns-video-bd.xhscdn.com/stream/110/258/01e6b3c4d5f.mp4';
  assert.equal(classifyMedia(xhsUrl, 'video/mp4').category, 'video');

  // X / Twitter HLS & Audio
  const xUrl = 'https://video.twimg.com/amplify_video/2129515119906651648/pl/avc1/720x1280/abc.m3u8';
  assert.equal(classifyMedia(xUrl, 'application/x-mpegURL').category, 'stream');

  // Disguised movie-site M3U8 served as text/plain
  const mvUrl = 'https://cdn.mvffm-cdn.net/hls/index.txt?type=m3u8&token=123';
  assert.equal(classifyMedia(mvUrl, 'text/plain').category, 'stream');

  // YouTube UMP / videoplayback audio & video
  const ytVideoUrl = 'https://rr3---sn-abc.googlevideo.com/videoplayback?id=123&itag=137&mime=video%2Fmp4&clen=5000000';
  const ytAudioUrl = 'https://rr3---sn-abc.googlevideo.com/videoplayback?id=123&itag=140&mime=audio%2Fmp4&clen=800000';
  const ytSabrAudio = 'https://rr3---sn-abc.googlevideo.com/videoplayback?id=123&itag=251&ump=1';
  assert.equal(classifyMedia(ytVideoUrl, 'application/vnd.yt-ump').category, 'video');
  assert.equal(classifyMedia(ytAudioUrl, 'application/vnd.yt-ump').category, 'audio');
  assert.equal(classifyMedia(ytSabrAudio, 'application/vnd.yt-ump').category, 'audio');

  // Instagram DASH audio with base64 efg param
  const igEfg = Buffer.from(JSON.stringify({ vencode_tag: 'dash_heaac_vbr_audio' })).toString('base64');
  const igAudioUrl = `https://scontent.cdninstagram.com/v/t50.2886-16/999_n.mp4?efg=${encodeURIComponent(igEfg)}&bytestart=0&byteend=900`;
  assert.equal(classifyMedia(normalizeMediaUrl(igAudioUrl), 'video/mp4').category, 'audio');

  // Multi-resolution grouping: YouTube edge nodes, Instagram xpv_asset_id, HLS/MP4 quality paths
  assert.equal(
    getMediaGroupKey({ url: 'https://rr1---sn-a.googlevideo.com/videoplayback?id=vid1&itag=137', category: 'video' }),
    getMediaGroupKey({ url: 'https://rr4---sn-b.googlevideo.com/videoplayback?id=vid1&itag=136', category: 'video' })
  );
  const igV1Efg = Buffer.from(JSON.stringify({ xpv_asset_id: 888999, vencode_tag: 'dash_baseline_1080' })).toString('base64');
  const igV2Efg = Buffer.from(JSON.stringify({ xpv_asset_id: 888999, vencode_tag: 'dash_baseline_720' })).toString('base64');
  assert.equal(
    getMediaGroupKey({ url: `https://scontent.cdninstagram.com/v/111.mp4?efg=${igV1Efg}`, category: 'video' }),
    getMediaGroupKey({ url: `https://scontent-lax3-1.cdninstagram.com/v/222.mp4?efg=${igV2Efg}`, category: 'video' })
  );
  assert.equal(
    getMediaGroupKey({ url: 'https://cdn.example.com/hls/1080p/index.m3u8', category: 'stream' }),
    getMediaGroupKey({ url: 'https://cdn.example.com/hls/720p/index.m3u8', category: 'stream' })
  );
  assert.equal(
    getMediaGroupKey({ url: 'https://cdn.example.com/videos/clip/1080p.mp4', category: 'video' }),
    getMediaGroupKey({ url: 'https://cdn.example.com/videos/clip/720p.mp4', category: 'video' })
  );

  // Codec hint detection
  assert.equal(extractCodecHint({ url: 'https://cdn.example.com/v.mp4', mime: 'video/mp4; codecs="avc1.4d401f"' }), 'H264');
  assert.equal(extractCodecHint({ url: 'https://cdn.example.com/v.mp4', mime: 'video/mp4; codecs="vp09.00.31.08"' }), 'VP9');
  assert.equal(extractCodecHint({ url: `https://scontent.cdninstagram.com/v/111.mp4?efg=${igV1Efg}`, mime: 'video/mp4' }), 'H264');
});

test('enforceSinglePlaying ensures at most one active playing item per tab', () => {
  const list = [
    { url: 'blob:https://x.com/1', isPlaying: true, timestamp: 100 },
    { url: 'blob:https://x.com/2', isPlaying: true, timestamp: 300 },
    { url: 'blob:https://x.com/3', isPlaying: true, timestamp: 200 }
  ];
  const changed = enforceSinglePlaying(list);
  assert.equal(changed, true);
  assert.deepEqual(
    list.map((x) => x.isPlaying),
    [false, true, false]
  );

  // Explicit activeUrl switches playback cleanly
  assert.equal(enforceSinglePlaying(list, 'blob:https://x.com/3'), true);
  assert.deepEqual(
    list.map((x) => x.isPlaying),
    [false, false, true]
  );

  // Explicit empty activeUrl clears all playing flags
  assert.equal(enforceSinglePlaying(list, ''), true);
  assert.deepEqual(
    list.map((x) => x.isPlaying),
    [false, false, false]
  );
});

test('findPairedAudioUrl strictly matches same asset ID and never steals audio for silent videos', () => {
  const efgA = Buffer.from(JSON.stringify({ xpv_asset_id: 111111, vencode_tag: 'dash_vp9' })).toString('base64');
  const efgB = Buffer.from(JSON.stringify({ xpv_asset_id: 222222, vencode_tag: 'dash_vp9' })).toString('base64');
  const efgBAudio = Buffer.from(JSON.stringify({ xpv_asset_id: 222222, vencode_tag: 'dash_heaac_vbr_audio' })).toString('base64');

  const igSilentVideo = {
    url: `https://scontent.cdninstagram.com/v/silent.mp4?efg=${efgA}`,
    category: 'video',
    isBlob: false,
    ext: 'mp4'
  };
  const igVideoWithAudio = {
    url: `https://scontent.cdninstagram.com/v/has_audio.mp4?efg=${efgB}`,
    category: 'video',
    isBlob: false,
    ext: 'mp4'
  };
  const igNoEfgVideo = {
    url: 'https://scontent.cdninstagram.com/v/no_efg.mp4',
    category: 'video',
    isBlob: false,
    ext: 'mp4'
  };
  const igAudioB = {
    url: `https://scontent.cdninstagram.com/v/audio_b.mp4?efg=${efgBAudio}`,
    category: 'audio',
    isBlob: false,
    ext: 'm4a'
  };

  // Silent video A must NOT borrow audio from video B
  assert.equal(findPairedAudioUrl(igSilentVideo, [igAudioB]), '');
  // Video B pairs cleanly with its own audio B
  assert.equal(findPairedAudioUrl(igVideoWithAudio, [igAudioB]), igAudioB.url);
  // Video without asset ID must NOT guess random CDN audio
  assert.equal(findPairedAudioUrl(igNoEfgVideo, [igAudioB]), '');

  // YouTube: only exact same `id` matches
  const ytV1 = { url: 'https://rr1---sn-a.googlevideo.com/videoplayback?id=vid1&itag=137', category: 'video', isBlob: false, ext: 'mp4' };
  const ytA1 = { url: 'https://rr3---sn-b.googlevideo.com/videoplayback?id=vid1&itag=140', category: 'audio', isBlob: false, ext: 'm4a' };
  const ytA2 = { url: 'https://rr3---sn-b.googlevideo.com/videoplayback?id=vid2&itag=140', category: 'audio', isBlob: false, ext: 'm4a' };
  assert.equal(findPairedAudioUrl(ytV1, [ytA2]), '');
  assert.equal(findPairedAudioUrl(ytV1, [ytA2, ytA1]), ytA1.url);
});

test('getBlobDuplicateKey deduplicates identical blob videos with different UUIDs', () => {
  const b1 = {
    url: 'blob:https://x.com/uuid-1111',
    isBlob: true,
    category: 'video',
    poster: 'https://pbs.twimg.com/amplify_video_thumb/999/img/abc.jpg',
    resolution: '1920x1080',
    duration: 28.4
  };
  const b2 = {
    url: 'blob:https://x.com/uuid-2222',
    isBlob: true,
    category: 'video',
    poster: 'https://pbs.twimg.com/amplify_video_thumb/999/img/abc.jpg',
    resolution: '1920x1080',
    duration: 28.2
  };
  const bOther = {
    url: 'blob:https://x.com/uuid-3333',
    isBlob: true,
    category: 'video',
    poster: 'https://pbs.twimg.com/amplify_video_thumb/888/img/xyz.jpg',
    resolution: '1920x1080',
    duration: 28.2
  };
  assert.equal(getBlobDuplicateKey(b1), getBlobDuplicateKey(b2));
  assert.equal(getMediaGroupKey(b1), getMediaGroupKey(b2));
  assert.notEqual(getBlobDuplicateKey(b1), getBlobDuplicateKey(bOther));
  assert.equal(getBlobDuplicateKey({ url: 'blob:https://x.com/no-poster', isBlob: true }), '');

  // Same http(s) poster collapses even when duration/resolution slightly differ (e.g. 0:08 vs 0:09)
  const bDiffDur = { ...b1, resolution: '640x360', duration: 29.1 };
  assert.equal(getBlobDuplicateKey(b1), getBlobDuplicateKey(bDiffDur));
});

test('countMediaGroups counts distinct media subjects instead of raw variants', () => {
  const items = [
    { url: 'https://video.twimg.com/amplify_video/123456789/pl/avc1/1280x720/a.m3u8', category: 'stream', size: 0 },
    { url: 'https://video.twimg.com/amplify_video/123456789/pl/avc1/640x360/b.m3u8', category: 'stream', size: 0 },
    { url: 'https://video.twimg.com/amplify_video/123456789/pl/mp4a/128000/c.m3u8', category: 'stream', size: 0 },
    { url: 'https://cdn.example.com/videos/clip/1080p.mp4', category: 'video', size: 500000 },
    { url: 'https://cdn.example.com/videos/clip/720p.mp4', category: 'video', size: 300000 },
    { url: 'https://cdn.example.com/sub/en.vtt', category: 'subtitle', size: 1024 }
  ];
  const counts = countMediaGroups(items, true);
  assert.deepEqual(counts, {
    all: 3,
    video: 1,
    audio: 0,
    stream: 1,
    subtitle: 1
  });
});

test('isHostIgnored matches exact and subdomain rules; buildCurlCommand escapes safely', () => {
  assert.equal(isHostIgnored('https://www.example.com/watch', ['example.com']), true);
  assert.equal(isHostIgnored('https://sub.cdn.example.com/v.mp4', ['*.example.com']), true);
  assert.equal(isHostIgnored('https://other.org/v.mp4', ['example.com']), false);

  const cmd = buildCurlCommand('https://cdn.example.com/a.mp4?x=1', 'https://www.example.com/page', 'demo.mp4');
  assert.equal(cmd.includes(`curl -L 'https://cdn.example.com/a.mp4?x=1'`), true);
  assert.equal(cmd.includes(`-H 'Referer: https://www.example.com/page'`), true);
  assert.equal(cmd.includes(`-H 'Origin: https://www.example.com'`), true);
  assert.equal(cmd.includes(`-o 'demo.mp4'`), true);
});

test('deduplicateBlobAgainstRealStreams hides blob duplicates when real stream shares poster', () => {
  const poster = 'https://pbs.twimg.com/amplify_video_thumb/12345/img/cover.jpg';
  const realStream = {
    url: 'https://video.twimg.com/amplify_video/12345/vid/1080.m4s',
    category: 'video',
    isBlob: false,
    poster,
    size: 788000
  };
  const blobDup = {
    url: 'blob:https://x.com/uuid-9999',
    category: 'video',
    isBlob: true,
    poster,
    size: 0
  };
  const blobUnique = {
    url: 'blob:https://x.com/uuid-unique',
    category: 'video',
    isBlob: true,
    poster: 'https://pbs.twimg.com/amplify_video_thumb/67890/img/other.jpg',
    size: 0
  };
  const result = deduplicateBlobAgainstRealStreams([realStream, blobDup, blobUnique], true);
  assert.equal(result.length, 2);
  assert.equal(result.includes(blobDup), false);
  assert.equal(result.includes(realStream), true);
  assert.equal(result.includes(blobUnique), true);
});

test('deduplicateBlobAgainstRealStreams deduplicates Instagram blob only when correlated with real stream', () => {
  const igRealMatched = {
    url: 'https://scontent-hkg4-1.cdninstagram.com/o1/v/t2/f2/m86/video.mp4',
    category: 'video',
    isBlob: false,
    poster: '',
    duration: 31.2,
    referer: 'https://www.instagram.com/',
    size: 0
  };
  const igBlobMatched = {
    url: 'blob:https://www.instagram.com/1111-2222',
    category: 'video',
    isBlob: true,
    poster: 'data:image/jpeg;base64,abc',
    duration: 31.0,
    referer: 'https://www.instagram.com/',
    size: 0
  };
  const igBlobUnmatched = {
    url: 'blob:https://www.instagram.com/5555-6666',
    category: 'video',
    isBlob: true,
    poster: 'data:image/jpeg;base64,xyz',
    duration: 12.0,
    referer: 'https://www.instagram.com/',
    size: 0
  };
  const result = deduplicateBlobAgainstRealStreams([igBlobMatched, igBlobUnmatched, igRealMatched], true);
  assert.equal(result.includes(igBlobMatched), false);
  assert.equal(result.includes(igRealMatched), true);
  assert.equal(result.includes(igBlobUnmatched), true);
});

test('classifyMedia rejects TypeScript .ts source files while accepting MPEG-TS video segments', () => {
  assert.equal(classifyMedia('https://localhost:5173/src/main.ts', 'text/javascript').isMedia, false);
  assert.equal(classifyMedia('https://localhost:5173/src/app.ts', 'application/typescript').isMedia, false);
  assert.equal(classifyMedia('https://example.com/code.ts', 'text/plain').isMedia, false);
  assert.equal(classifyMedia('https://example.com/code.ts', 'text/typescript').isMedia, false);
  assert.equal(classifyMedia('https://cdn.example.com/hls/seg_001.ts', 'video/mp2t').category, 'segment');
  assert.equal(classifyMedia('https://cdn.example.com/hls/seg_002.ts', 'application/octet-stream').category, 'segment');
});

test('classifyMedia rejects GIFs and X tweet_video loops; hideSegments defaults to true', () => {
  assert.equal(DEFAULT_SETTINGS.hideSegments, true);
  assert.equal(classifyMedia('https://example.com/funny.gif', 'image/gif').isMedia, false);
  assert.equal(classifyMedia('https://example.com/anim.mp4', 'video/gif').isMedia, false);
  assert.equal(classifyMedia('https://video.twimg.com/tweet_video/abc123.mp4', 'video/mp4').isMedia, false);
});

test('parseMp4Duration extracts duration from moov/mvhd and fMP4 moov/mvex/mehd', () => {
  const box = (type, payload) => {
    const out = new Uint8Array(8 + payload.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, out.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(payload, 8);
    return out;
  };
  const concat = (...arrs) => {
    const len = arrs.reduce((s, a) => s + a.length, 0);
    const out = new Uint8Array(len);
    let off = 0;
    for (const a of arrs) {
      out.set(a, off);
      off += a.length;
    }
    return out;
  };

  // Case 1: mvhd v0 with timescale=1000, duration=31250 => 31.25s
  const mvhdV0 = new Uint8Array(24);
  const v0View = new DataView(mvhdV0.buffer);
  v0View.setUint32(12, 1000, false);
  v0View.setUint32(16, 31250, false);
  const mp4 = box('moov', box('mvhd', mvhdV0));
  assert.equal(parseMp4Duration(mp4), 31.25);

  // Case 2: fMP4 where mvhd duration=0 and mvex/mehd carries 8400ms => 8.4s
  const mvhdZero = new Uint8Array(24);
  new DataView(mvhdZero.buffer).setUint32(12, 1000, false);
  const mehdV0 = new Uint8Array(8);
  new DataView(mehdV0.buffer).setUint32(4, 8400, false);
  const fmp4 = box('moov', concat(box('mvhd', mvhdZero), box('mvex', box('mehd', mehdV0))));
  assert.equal(parseMp4Duration(fmp4), 8.4);

  // Case 3: DASH top-level sidx box with timescale=1000 and 2 subsegments (5000 + 4500 => 9.5s)
  const sidxPayload = new Uint8Array(24 + 24);
  const sView = new DataView(sidxPayload.buffer);
  sView.setUint32(8, 1000, false); // timescale
  sView.setUint16(22, 2, false); // reference_count
  sView.setUint32(24 + 4, 5000, false); // subsegment 1 dur
  sView.setUint32(36 + 4, 4500, false); // subsegment 2 dur
  assert.equal(parseMp4Duration(box('sidx', sidxPayload)), 9.5);

  assert.equal(parseMp4Duration(new Uint8Array(4)), 0);
});

test('remuxToMp4 converts synthetic MPEG-TS (H.264 + AAC) into playable ISO-BMFF MP4', async () => {
  const makeTsPacket = (pid, pusi, payload) => {
    const pkt = new Uint8Array(188);
    pkt.fill(0xff);
    pkt[0] = 0x47;
    pkt[1] = (pusi ? 0x40 : 0x00) | ((pid >>> 8) & 0x1f);
    pkt[2] = pid & 0xff;
    const maxPayload = 184;
    if (payload.length >= maxPayload) {
      pkt[3] = 0x10; // payload only
      pkt.set(payload.subarray(0, maxPayload), 4);
    } else {
      const afLen = maxPayload - payload.length - 1;
      pkt[3] = 0x30; // adaptation + payload
      pkt[4] = afLen;
      if (afLen > 0) pkt[5] = 0x00;
      pkt.set(payload, 5 + afLen);
    }
    return pkt;
  };

  // PAT: program 1 -> PMT PID 0x1000
  const pat = new Uint8Array([
    0x00, // pointer_field
    0x00, 0xb0, 0x0d, 0x00, 0x01, 0xc1, 0x00, 0x00,
    0x00, 0x01, 0xf0, 0x00, // prog 1 -> PID 0x1000
    0x00, 0x00, 0x00, 0x00
  ]);
  // PMT: H.264 (0x1B) on PID 0x0100, AAC (0x0F) on PID 0x0101
  const pmt = new Uint8Array([
    0x00, // pointer_field
    0x02, 0xb0, 0x17, 0x00, 0x01, 0xc1, 0x00, 0x00,
    0xe1, 0x00, 0xf0, 0x00,
    0x1b, 0xe1, 0x00, 0xf0, 0x00,
    0x0f, 0xe1, 0x01, 0xf0, 0x00,
    0x00, 0x00, 0x00, 0x00
  ]);

  const makePtsBytes = (pts) => {
    const b0 = 0x21 | (((pts / 536870912) & 0x07) << 1);
    const b1 = (pts >>> 22) & 0xff;
    const b2 = 0x01 | (((pts >>> 15) & 0x7f) << 1);
    const b3 = (pts >>> 7) & 0xff;
    const b4 = 0x01 | ((pts & 0x7f) << 1);
    return [b0, b1, b2, b3, b4];
  };

  // Minimal H.264 Annex-B SPS + PPS + IDR slice
  const videoEs = new Uint8Array([
    0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x1e, 0xd9, 0x00, 0xa0, 0x47, 0xfe, 0x88,
    0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80,
    0, 0, 0, 1, 0x65, 0x88, 0x84, 0x00, 0x10
  ]);
  const videoPes = new Uint8Array([
    0, 0, 1, 0xe0, 0, 0, 0x80, 0x80, 5,
    ...makePtsBytes(90000),
    ...videoEs
  ]);

  // Minimal AAC ADTS frame (44.1kHz, stereo, frameLen = 10)
  const frameLen = 10;
  const audioPes = new Uint8Array([
    0, 0, 1, 0xc0, 0, 0, 0x80, 0x80, 5,
    ...makePtsBytes(90000),
    0xff, 0xf1, 0x50, 0x80 | ((frameLen >>> 11) & 0x03), (frameLen >>> 3) & 0xff, ((frameLen & 0x07) << 5) | 0x1f, 0xfc,
    0x21, 0x10, 0x04
  ]);

  const tsData = new Uint8Array(188 * 4);
  tsData.set(makeTsPacket(0x0000, true, pat), 0);
  tsData.set(makeTsPacket(0x1000, true, pmt), 188);
  tsData.set(makeTsPacket(0x0100, true, videoPes), 188 * 2);
  tsData.set(makeTsPacket(0x0101, true, audioPes), 188 * 3);

  const mp4Blob = remuxToMp4(tsData);
  assert.ok(mp4Blob, 'remuxToMp4 should return a Blob for valid MPEG-TS');
  const mp4Bytes = new Uint8Array(await mp4Blob.arrayBuffer());
  assert.equal(isIsoBmff(mp4Bytes), true);

  const tracks = parseIsoBmffTracks(mp4Bytes);
  assert.equal(tracks.length, 2);
  assert.ok(tracks.some((t) => t.kind === 'video'));
  assert.ok(tracks.some((t) => t.kind === 'audio'));
});

test('remuxToMp4 converts synthetic FLV (H.264 + AAC) into playable ISO-BMFF MP4 and detects MKV', async () => {
  const makeFlvTag = (tagType, tsMs, payload) => {
    const out = new Uint8Array(11 + payload.length + 4);
    out[0] = tagType;
    out[1] = (payload.length >>> 16) & 0xff;
    out[2] = (payload.length >>> 8) & 0xff;
    out[3] = payload.length & 0xff;
    out[4] = (tsMs >>> 16) & 0xff;
    out[5] = (tsMs >>> 8) & 0xff;
    out[6] = tsMs & 0xff;
    out[7] = (tsMs >>> 24) & 0xff;
    out.set(payload, 11);
    const prevSize = 11 + payload.length;
    const dv = new DataView(out.buffer);
    dv.setUint32(11 + payload.length, prevSize, false);
    return out;
  };

  const header = new Uint8Array([0x46, 0x4c, 0x56, 0x01, 0x05, 0, 0, 0, 9, 0, 0, 0, 0]);
  // Minimal AVCDecoderConfigurationRecord
  const avcC = new Uint8Array([
    1, 0x42, 0xc0, 0x1e, 0xff,
    0xe1, 0, 4, 0x67, 0x42, 0xc0, 0x1e,
    1, 0, 4, 0x68, 0xce, 0x3c, 0x80
  ]);
  const vSeq = makeFlvTag(9, 0, new Uint8Array([0x17, 0x00, 0, 0, 0, ...avcC]));
  const vNalu = makeFlvTag(9, 33, new Uint8Array([0x17, 0x01, 0, 0, 0, 0, 0, 0, 3, 0x65, 0x88, 0x84]));
  // AAC 44.1kHz stereo AudioSpecificConfig: 0x12, 0x10
  const aSeq = makeFlvTag(8, 0, new Uint8Array([0xaf, 0x00, 0x12, 0x10]));
  const aRaw = makeFlvTag(8, 23, new Uint8Array([0xaf, 0x01, 0x21, 0x10, 0x04]));

  const flv = new Uint8Array(header.length + vSeq.length + vNalu.length + aSeq.length + aRaw.length);
  let off = 0;
  for (const part of [header, vSeq, vNalu, aSeq, aRaw]) {
    flv.set(part, off);
    off += part.length;
  }

  assert.equal(detectTransmuxerId(flv), 'flv');
  const mp4Blob = remuxToMp4(flv);
  assert.ok(mp4Blob);
  const mp4Bytes = new Uint8Array(await mp4Blob.arrayBuffer());
  assert.equal(isIsoBmff(mp4Bytes), true);
  const tracks = parseIsoBmffTracks(mp4Bytes);
  assert.equal(tracks.length, 2);
  assert.ok(tracks.some((t) => t.kind === 'video'));
  assert.ok(tracks.some((t) => t.kind === 'audio'));

  // MKV / WebM EBML header detection
  const mkvSig = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00]);
  assert.equal(detectTransmuxerId(mkvSig), 'mkv-webm');
  assert.throws(() => remuxToMp4(mkvSig), /MKV\/WebM/);
});

test('remuxToMp4 splits multi-frame PES via AUD and computes median duration', async () => {
  const makeTsPacket = (pid, pusi, payload) => {
    const pkt = new Uint8Array(188);
    pkt.fill(0xff);
    pkt[0] = 0x47;
    pkt[1] = (pusi ? 0x40 : 0x00) | ((pid >>> 8) & 0x1f);
    pkt[2] = pid & 0xff;
    const maxPayload = 184;
    if (payload.length >= maxPayload) {
      pkt[3] = 0x10;
      pkt.set(payload.subarray(0, maxPayload), 4);
    } else {
      const afLen = maxPayload - payload.length - 1;
      pkt[3] = 0x30;
      pkt[4] = afLen;
      if (afLen > 0) pkt[5] = 0x00;
      pkt.set(payload, 5 + afLen);
    }
    return pkt;
  };
  const pat = new Uint8Array([
    0x00, 0x00, 0xb0, 0x0d, 0x00, 0x01, 0xc1, 0x00, 0x00,
    0x00, 0x01, 0xf0, 0x00, 0x00, 0x00, 0x00, 0x00
  ]);
  const pmt = new Uint8Array([
    0x00, 0x02, 0xb0, 0x12, 0x00, 0x01, 0xc1, 0x00, 0x00,
    0xe1, 0x00, 0xf0, 0x00,
    0x1b, 0xe1, 0x00, 0xf0, 0x00,
    0x00, 0x00, 0x00, 0x00
  ]);
  const makePtsBytes = (pts) => [
    0x21 | (((pts / 536870912) & 0x07) << 1),
    (pts >>> 22) & 0xff,
    0x01 | (((pts >>> 15) & 0x7f) << 1),
    (pts >>> 7) & 0xff,
    0x01 | ((pts & 0x7f) << 1)
  ];
  // Single PES containing TWO H.264 frames separated by AUD (0x09)
  const videoEs = new Uint8Array([
    0, 0, 0, 1, 0x09, 0xf0,
    0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x1e, 0xd9, 0x00, 0xa0, 0x47, 0xfe, 0x88,
    0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80,
    0, 0, 0, 1, 0x65, 0x88, 0x84, 0x00, 0x10,
    0, 0, 0, 1, 0x09, 0xf0,
    0, 0, 0, 1, 0x41, 0x9a, 0x24, 0x6c, 0x40
  ]);
  const videoPes = new Uint8Array([
    0, 0, 1, 0xe0, 0, 0, 0x80, 0x80, 5,
    ...makePtsBytes(90000),
    ...videoEs
  ]);
  const tsData = new Uint8Array(188 * 3);
  tsData.set(makeTsPacket(0x0000, true, pat), 0);
  tsData.set(makeTsPacket(0x1000, true, pmt), 188);
  tsData.set(makeTsPacket(0x0100, true, videoPes), 188 * 2);

  const mp4Blob = remuxToMp4(tsData);
  assert.ok(mp4Blob);
  const tracks = parseIsoBmffTracks(new Uint8Array(await mp4Blob.arrayBuffer()));
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].samples.length, 2, 'Should split 2 access units via AUD');
  assert.equal(tracks[0].samples[0].isSync, true);
  assert.equal(tracks[0].samples[1].isSync, false);
});
