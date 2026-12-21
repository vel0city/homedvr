/**
 * On-the-fly HLS transcoder.
 *
 * OTA broadcasts use MPEG-2 video + AC-3 audio (ATSC 1.0) or HEVC + AC-4 (ATSC 3.0).
 * No browser MSE supports either codec directly, so we transcode to H.264/AAC via FFmpeg
 * and serve as HLS so any browser can play it.
 *
 * Hardware acceleration priority: h264_qsv (Intel QuickSync) → h264_vaapi (AMD/Intel VAAPI)
 * → libx264 (software fallback). Detection runs once at startup via probeEncoder().
 *
 * One FFmpeg process per channel+quality combination, shared across all viewers.
 * Idle sessions are killed after IDLE_KILL_MS of no segment requests.
 */
import ffmpeg from 'fluent-ffmpeg';
import path from 'path';
import os from 'os';
import fs from 'fs';
import { promisify } from 'util';

export const HLS_BASE = path.join(os.tmpdir(), 'homedvr-hls');
const IDLE_KILL_MS = 60_000;
const PLAYLIST_TIMEOUT_MS = 20_000;
const VAAPI_DEVICE = process.env.VAAPI_DEVICE ?? '/dev/dri/renderD128';

export const QUALITY_PRESETS = {
  high:   { label: 'High (4 Mbps)',   videoBitrate: '4000k', maxrate: '5000k', bufsize: '8000k' },
  medium: { label: 'Medium (2 Mbps)', videoBitrate: '2000k', maxrate: '2500k', bufsize: '4000k' },
  low:    { label: 'Low (800 kbps)',  videoBitrate: '800k',  maxrate: '1000k', bufsize: '2000k' },
};
export const DEFAULT_QUALITY = 'high';

// session key: `${guideNumber}:${quality}`
const sessions = new Map();

fs.mkdirSync(HLS_BASE, { recursive: true });

// ── Hardware encoder detection ────────────────────────────────────────────────

let _hwEncoder = null; // resolved once, then cached

function probeEncoder(extraInputOpts, extraOutputOpts) {
  return new Promise((resolve) => {
    const proc = ffmpeg()
      .input('testsrc=size=320x240:rate=30:duration=0.5')
      .inputFormat('lavfi')
      .inputOptions(extraInputOpts)
      .outputOptions([...extraOutputOpts, '-frames:v 15', '-f null'])
      .output('/dev/null');
    proc.on('end', () => resolve(true));
    proc.on('error', () => resolve(false));
    proc.run();
  });
}

export async function detectEncoder() {
  if (_hwEncoder !== null) return _hwEncoder;

  const getEncoders = promisify(ffmpeg.getAvailableEncoders.bind(ffmpeg));
  let encoders = {};
  try { encoders = await getEncoders(); } catch { /* ignore */ }

  // 1. Intel QuickSync (encode-only; CPU decodes MPEG-2, QSV encodes H.264)
  if ('h264_qsv' in encoders) {
    const ok = await probeEncoder([], ['-c:v h264_qsv', '-b:v 1M']);
    if (ok) {
      _hwEncoder = { name: 'h264_qsv', label: 'Intel QuickSync (h264_qsv)' };
      console.log('[Transcoder] Hardware encoder: h264_qsv (Intel QuickSync)');
      return _hwEncoder;
    }
  }

  // 2. VAAPI — AMD or Intel via libva (encode-only, same CPU decode rationale)
  if ('h264_vaapi' in encoders && fs.existsSync(VAAPI_DEVICE)) {
    const ok = await probeEncoder(
      [`-vaapi_device ${VAAPI_DEVICE}`],
      ['-vf format=nv12,hwupload', '-c:v h264_vaapi', '-b:v 1M']
    );
    if (ok) {
      _hwEncoder = { name: 'h264_vaapi', label: `VAAPI (h264_vaapi @ ${VAAPI_DEVICE})` };
      console.log(`[Transcoder] Hardware encoder: h264_vaapi (VAAPI @ ${VAAPI_DEVICE})`);
      return _hwEncoder;
    }
  }

  _hwEncoder = { name: 'libx264', label: 'Software (libx264)' };
  console.log('[Transcoder] Hardware encoder: none, using libx264 (software)');
  return _hwEncoder;
}

export function encoderInfo() {
  if (_hwEncoder) return { ..._hwEncoder, presets: QUALITY_PRESETS, defaultQuality: DEFAULT_QUALITY };
  return { name: null, label: 'Detecting…', presets: QUALITY_PRESETS, defaultQuality: DEFAULT_QUALITY };
}

// ── Encoder option builder ────────────────────────────────────────────────────

// vod=true: keep all segments (hls_list_size 0, no delete) so the player can seek
function buildOptions(encoderName, quality, { vod = false } = {}) {
  const q = QUALITY_PRESETS[quality] ?? QUALITY_PRESETS.high;
  const { videoBitrate, maxrate, bufsize } = q;

  const hlsTail = [
    '-c:a aac', '-ac 2', '-ar 48000', '-b:a 128k',
    '-avoid_negative_ts make_zero',
    '-f hls', '-hls_time 4',
    ...(vod
      ? ['-hls_list_size 0', '-hls_flags append_list']
      : ['-hls_list_size 10', '-hls_flags delete_segments+append_list']),
    '-hls_segment_type mpegts',
  ];

  if (encoderName === 'h264_qsv') {
    return {
      inputOpts: ['-analyzeduration 10M', '-probesize 10M'],
      outputOpts: [
        '-c:v h264_qsv', '-preset veryfast',
        `-b:v ${videoBitrate}`, `-maxrate ${maxrate}`,
        ...hlsTail,
      ],
    };
  }

  if (encoderName === 'h264_vaapi') {
    return {
      inputOpts: ['-analyzeduration 10M', '-probesize 10M', `-vaapi_device ${VAAPI_DEVICE}`],
      outputOpts: [
        '-vf format=nv12,hwupload',
        '-c:v h264_vaapi',
        `-b:v ${videoBitrate}`, `-maxrate ${maxrate}`, `-bufsize ${bufsize}`,
        ...hlsTail,
      ],
    };
  }

  return {
    inputOpts: ['-analyzeduration 10M', '-probesize 10M'],
    outputOpts: [
      '-c:v libx264', '-preset ultrafast',
      `-b:v ${videoBitrate}`, `-maxrate ${maxrate}`, `-bufsize ${bufsize}`,
      ...hlsTail,
    ],
  };
}

// ── Session management ────────────────────────────────────────────────────────

export function hlsDirFor(guideNumber, quality = DEFAULT_QUALITY) {
  return path.join(HLS_BASE, `${guideNumber.replace(/\./g, '_')}_${quality}`);
}

export async function ensureHlsSession(guideNumber, streamUrl, quality = DEFAULT_QUALITY) {
  const sessionKey = `${guideNumber}:${quality}`;

  if (sessions.has(sessionKey)) {
    const s = sessions.get(sessionKey);
    s.lastAccess = Date.now();
    await waitForPlaylist(path.join(s.hlsDir, 'index.m3u8'), PLAYLIST_TIMEOUT_MS, s);
    return s.hlsDir;
  }

  const encoder = await detectEncoder();
  const dir = hlsDirFor(guideNumber, quality);
  fs.mkdirSync(dir, { recursive: true });

  for (const f of fs.readdirSync(dir)) {
    try { fs.unlinkSync(path.join(dir, f)); } catch {}
  }

  const playlistPath = path.join(dir, 'index.m3u8');
  const session = { proc: null, lastAccess: Date.now(), hlsDir: dir, idleTimer: null };
  sessions.set(sessionKey, session);

  const { inputOpts, outputOpts } = buildOptions(encoder.name, quality);

  const proc = ffmpeg(streamUrl)
    .inputOptions(inputOpts)
    .outputOptions([...outputOpts, `-hls_segment_filename ${path.join(dir, 'seg%d.ts')}`])
    .output(playlistPath)
    .on('start', () => console.log(`[Transcoder] ${sessionKey} started (${encoder.name})`))
    .on('error', (err) => {
      session.error = err.message.split('\n')[0];
      if (!err.message.includes('SIGTERM') && !err.message.includes('SIGKILL')) {
        console.error(`[Transcoder] ${sessionKey} error:`, err.message);
      }
      clearIdleTimer(sessionKey);
      sessions.delete(sessionKey);
    })
    .on('end', () => {
      clearIdleTimer(sessionKey);
      sessions.delete(sessionKey);
    });

  proc.run();
  session.proc = proc;
  scheduleIdleCheck(sessionKey);

  await waitForPlaylist(playlistPath, PLAYLIST_TIMEOUT_MS, session);
  return dir;
}

export function touchSession(guideNumber, quality = DEFAULT_QUALITY) {
  const s = sessions.get(`${guideNumber}:${quality}`);
  if (s) s.lastAccess = Date.now();
}

export function stopSession(guideNumber, quality = DEFAULT_QUALITY) {
  const key = `${guideNumber}:${quality}`;
  const s = sessions.get(key);
  if (s) {
    clearIdleTimer(key);
    s.proc.kill('SIGTERM');
    sessions.delete(key);
  }
}

export function activeSessions() {
  return [...sessions.keys()];
}

function scheduleIdleCheck(key) {
  const timer = setInterval(() => {
    const s = sessions.get(key);
    if (!s) { clearInterval(timer); return; }
    if (Date.now() - s.lastAccess > IDLE_KILL_MS) {
      console.log(`[Transcoder] Stopping idle session: ${key}`);
      s.proc.kill('SIGTERM');
      sessions.delete(key);
      clearInterval(timer);
    }
  }, 10_000);
  const s = sessions.get(key);
  if (s) s.idleTimer = timer;
}

function clearIdleTimer(key) {
  const s = sessions.get(key);
  if (s?.idleTimer) clearInterval(s.idleTimer);
}

/**
 * Resolve once ffmpeg has written the first playlist. Rejects right away with
 * ffmpeg's error if the session's process fails first, instead of waiting out
 * the full timeout.
 */
function waitForPlaylist(playlistPath, timeoutMs, session = null) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      if (!fs.existsSync(playlistPath) || fs.statSync(playlistPath).size === 0) {
        if (session?.error) {
          return reject(new Error(`ffmpeg failed: ${session.error}`));
        }
        if (Date.now() - start > timeoutMs) {
          return reject(new Error('Timed out waiting for the HLS playlist'));
        }
        return setTimeout(check, 250);
      }
      resolve();
    };
    check();
  });
}

// ── Recording (VOD) sessions ──────────────────────────────────────────────────

export function hlsDirForRecording(recordingId, quality = DEFAULT_QUALITY) {
  return path.join(HLS_BASE, `rec_${recordingId}_${quality}`);
}

export async function ensureRecordingSession(recordingId, filepath, quality = DEFAULT_QUALITY) {
  const sessionKey = `rec:${recordingId}:${quality}`;

  if (sessions.has(sessionKey)) {
    const s = sessions.get(sessionKey);
    s.lastAccess = Date.now();
    await waitForPlaylist(path.join(s.hlsDir, 'index.m3u8'), PLAYLIST_TIMEOUT_MS, s);
    return s.hlsDir;
  }

  const dir = hlsDirForRecording(recordingId, quality);

  // If a complete playlist already exists on disk (prior transcode), reuse it
  const existingPlaylist = path.join(dir, 'index.m3u8');
  if (fs.existsSync(existingPlaylist)) {
    const contents = fs.readFileSync(existingPlaylist, 'utf-8');
    if (contents.includes('#EXT-X-ENDLIST')) return dir;
  }

  const encoder = await detectEncoder();
  fs.mkdirSync(dir, { recursive: true });

  // Clear any stale partial segments
  for (const f of fs.readdirSync(dir)) {
    try { fs.unlinkSync(path.join(dir, f)); } catch {}
  }

  const playlistPath = path.join(dir, 'index.m3u8');
  const session = { proc: null, lastAccess: Date.now(), hlsDir: dir, idleTimer: null };
  sessions.set(sessionKey, session);

  const { inputOpts, outputOpts } = buildOptions(encoder.name, quality, { vod: true });
  // Device recordings are HTTP URLs. While a recording is still in progress,
  // ffmpeg's default ranged request ("Range: bytes=0-") has been seen to read
  // 0 bytes from the HDHomeRun ("Invalid data found when processing input").
  // Reading as a plain stream avoids range requests; the transcode only ever
  // reads the input front to back, so nothing is lost.
  if (/^https?:\/\//i.test(filepath)) inputOpts.push('-seekable 0');

  const proc = ffmpeg(filepath)
    .inputOptions(inputOpts)
    .outputOptions([...outputOpts, `-hls_segment_filename ${path.join(dir, 'seg%d.ts')}`])
    .output(playlistPath)
    .on('start', () => console.log(`[Transcoder] ${sessionKey} started (${encoder.name})`))
    .on('error', (err) => {
      session.error = err.message.split('\n')[0];
      if (!err.message.includes('SIGTERM') && !err.message.includes('SIGKILL')) {
        console.error(`[Transcoder] ${sessionKey} error:`, err.message);
      }
      clearIdleTimer(sessionKey);
      sessions.delete(sessionKey);
    })
    .on('end', () => {
      console.log(`[Transcoder] ${sessionKey} finished`);
      clearIdleTimer(sessionKey);
      sessions.delete(sessionKey); // files stay on disk for playback
    });

  proc.run();
  session.proc = proc;
  scheduleIdleCheck(sessionKey);

  await waitForPlaylist(playlistPath, PLAYLIST_TIMEOUT_MS, session);
  return dir;
}

export function touchRecordingSession(recordingId, quality = DEFAULT_QUALITY) {
  const s = sessions.get(`rec:${recordingId}:${quality}`);
  if (s) s.lastAccess = Date.now();
}

// ── Startup cleanup & graceful shutdown ──────────────────────────────────────

/**
 * Kill any ffmpeg processes outputting to our HLS_BASE directory that this
 * process didn't start (orphans from a previous server restart).
 */
export function killOrphanedFfmpeg() {
  import('node:child_process').then(({ execFileSync }) => {
    try {
      // pkill -f matches ffmpeg commands that mention our HLS directory. No shell:
      // the pattern is passed as a single argument. pkill exits 1 when nothing
      // matched, which lands in the catch below.
      const escaped = HLS_BASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      execFileSync('pkill', ['-f', `ffmpeg.*${escaped}`], { stdio: 'ignore' });
      console.log('[Transcoder] Sent SIGTERM to any orphaned ffmpeg processes');
    } catch {}
  }).catch(() => {});
}

function stopAllSessions() {
  for (const [key, s] of sessions) {
    try {
      clearIdleTimer(key);
      s.proc?.kill('SIGTERM');
    } catch {}
  }
  sessions.clear();
}

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    stopAllSessions();
    process.exit(0);
  });
}

// Kick off detection immediately so it's ready before the first stream request
detectEncoder();
killOrphanedFfmpeg();
