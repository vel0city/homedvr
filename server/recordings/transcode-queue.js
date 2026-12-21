/**
 * Background H.264 transcode queue.
 *
 * Converts recordings to H.264 MKV for local storage / Google TV playback:
 *   - Local FFmpeg recordings (raw MPEG-2 .ts captured with -c copy). Encoding live
 *     isn't safe on this CPU (1080i barely encodes at 1x real time, and the tuner
 *     stream can't wait), so captures are converted after they finish. The MKV
 *     replaces the .ts once verified.
 *   - Device (HDHomeRun) recordings from series with sync_local enabled. They're
 *     downloaded, converted, and stored as local_filepath; the device copy is kept.
 *
 * Output: H.264 (libx264, source resolution, deinterlaced), every audio track
 * copied as-is (AC-3 incl. 5.1), and closed captions as an SRT subtitle track
 * extracted from the source (complete, unlike re-embedding them in H.264; see encode()).
 *
 * One job at a time, at reduced CPU priority (nice), so live TV and recordings win.
 * Queue state lives in the DB (recordings.transcode_status), so it survives restarts.
 */
import { spawn, execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { getDb } from '../db.js';
import { buildRecordingPath } from './ffmpeg.js';
import { RECORDINGS_DIR } from '../paths.js';

const CRF = process.env.TRANSCODE_CRF || '21';
const PRESET = process.env.TRANSCODE_PRESET || 'veryfast';
const NICE = process.env.TRANSCODE_NICE || '15';
const WORK_DIR = path.join(RECORDINGS_DIR, '.transcode');           // big temp files
const LINK_DIR = path.join(os.tmpdir(), 'homedvr-transcode');        // filter-safe paths
const DOWNLOAD_IDLE_MS = 60_000;

// In-memory progress for the running job: { id, phase, pct }
let current = null;
let currentProc = null;
let running = false;

const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function transcodeProgress(id) {
  return current && current.id === id ? { phase: current.phase, pct: current.pct } : null;
}

/** Mark a recording for conversion and kick the worker. */
export function enqueueTranscode(id) {
  getDb()
    .prepare(`UPDATE recordings SET transcode_status = 'queued', transcode_error = NULL
              WHERE id = ? AND (transcode_status IS NULL OR transcode_status = 'failed')`)
    .run(id);
  kickTranscodeQueue();
}

/** Stop a running job / drop a queued one (e.g. the recording is being deleted). */
export function cancelTranscode(id) {
  if (current?.id === id && currentProc) {
    current.cancelled = true;
    currentProc.kill('SIGTERM');
  }
  getDb()
    .prepare(`UPDATE recordings SET transcode_status = NULL WHERE id = ? AND transcode_status IN ('queued','running')`)
    .run(id);
}

/**
 * Link device recordings to series rules (by SiliconDust SeriesID, else by title)
 * and queue every finished device episode of a sync_local series that isn't
 * stored locally yet. Returns the number newly queued.
 */
export function queueSeriesSync() {
  const db = getDb();
  db.prepare(`
    UPDATE recordings
    SET series_rule_id = (SELECT s.id FROM series_rules s WHERE lower(s.title) = lower(recordings.title) LIMIT 1)
    WHERE device_recording_id IS NOT NULL AND series_rule_id IS NULL
      AND EXISTS (SELECT 1 FROM series_rules s WHERE lower(s.title) = lower(recordings.title))
  `).run();

  const now = Math.floor(Date.now() / 1000);
  const r = db.prepare(`
    UPDATE recordings SET transcode_status = 'queued', transcode_error = NULL
    WHERE device_recording_id IS NOT NULL AND status = 'completed'
      AND local_filepath IS NULL AND transcode_status IS NULL
      AND end_time < ?   -- skip episodes the device is still recording
      AND series_rule_id IN (SELECT id FROM series_rules WHERE sync_local = 1)
  `).run(now - 120);
  if (r.changes > 0) {
    console.log(`[Transcode] Queued ${r.changes} device recording(s) for local sync`);
    kickTranscodeQueue();
  }
  return r.changes;
}

/** Remove queued (not running) device syncs for a series whose sync was turned off. */
export function dequeueSeriesSync(seriesRuleId) {
  getDb().prepare(`
    UPDATE recordings SET transcode_status = NULL
    WHERE series_rule_id = ? AND device_recording_id IS NOT NULL AND transcode_status = 'queued'
  `).run(seriesRuleId);
}

/** Call once at startup: recover interrupted jobs, queue unconverted local captures. */
export function initTranscodeQueue() {
  // ffmpeg children can outlive a killed server; stop any still writing our temp files
  try {
    execFileSync('pkill', ['-f', `ffmpeg.*(${escapeRegex(WORK_DIR)}|${escapeRegex(LINK_DIR)})`]);
    console.log('[Transcode] Stopped leftover conversion process(es) from a previous run');
  } catch { /* exit 1 = nothing matched */ }

  fs.mkdirSync(WORK_DIR, { recursive: true });
  fs.mkdirSync(LINK_DIR, { recursive: true });
  for (const dir of [WORK_DIR, LINK_DIR]) {
    for (const f of fs.readdirSync(dir)) {
      try { fs.rmSync(path.join(dir, f), { force: true }); } catch {}
    }
  }
  const db = getDb();
  db.prepare(`UPDATE recordings SET transcode_status = 'queued' WHERE transcode_status = 'running'`).run();
  // Local captures that finished but were never converted (e.g. before this feature)
  db.prepare(`
    UPDATE recordings SET transcode_status = 'queued'
    WHERE device_recording_id IS NULL AND hdhr_rule_id IS NULL AND status = 'completed'
      AND transcode_status IS NULL AND filepath LIKE '%.ts'
  `).run();
  queueSeriesSync();
  kickTranscodeQueue();
}

export function kickTranscodeQueue() {
  if (running) return;
  running = true;
  setImmediate(async () => {
    try {
      for (;;) {
        const next = getDb()
          .prepare(`SELECT * FROM recordings WHERE transcode_status = 'queued' ORDER BY id LIMIT 1`)
          .get();
        if (!next) break;
        await runJob(next);
      }
    } catch (e) {
      console.error('[Transcode] Queue worker error:', e.message);
    } finally {
      running = false;
      current = null;
      currentProc = null;
    }
  });
}

// ── Job ──────────────────────────────────────────────────────────────────────

async function runJob(rec) {
  const db = getDb();
  const isDevice = !!rec.device_recording_id;
  const label = `${rec.id} "${rec.title}${rec.season && rec.episode ? ` S${rec.season}E${rec.episode}` : ''}"`;
  db.prepare(`UPDATE recordings SET transcode_status = 'running', transcode_error = NULL WHERE id = ?`).run(rec.id);
  current = { id: rec.id, phase: 'starting', pct: 0, cancelled: false };

  const tmpSrc = path.join(WORK_DIR, `${rec.id}.src.ts`);
  const tmpSrt = path.join(WORK_DIR, `${rec.id}.srt`);
  const tmpOut = path.join(WORK_DIR, `${rec.id}.mkv.part`);
  const link = path.join(LINK_DIR, `${rec.id}.ts`);
  const cleanup = () => {
    for (const f of [tmpSrt, tmpOut, link, ...(isDevice ? [tmpSrc] : [])]) {
      try { fs.rmSync(f, { force: true }); } catch {}
    }
  };

  try {
    // 1. Source file
    let src;
    if (isDevice) {
      console.log(`[Transcode] ${label}: downloading from device`);
      current.phase = 'download';
      await download(rec.filepath, tmpSrc);
      src = tmpSrc;
    } else {
      src = rec.filepath;
      if (!src || !fs.existsSync(src)) throw new Error(`Source file missing: ${src}`);
    }
    const srcDuration = await probeDuration(src);

    // 2. Captions → SRT (lavfi movie source needs a filter-safe path; use a symlink)
    current.phase = 'captions'; current.pct = 0;
    fs.symlinkSync(path.resolve(src), link);
    const cues = await extractCaptions(link, tmpSrt);
    console.log(`[Transcode] ${label}: ${cues} caption cue(s)`);

    // 3. Encode
    console.log(`[Transcode] ${label}: encoding H.264 (crf ${CRF}, ${PRESET})`);
    current.phase = 'encode'; current.pct = 0;
    try {
      await encode(src, cues > 0 ? tmpSrt : null, tmpOut, rec, srcDuration, { allAudio: true });
    } catch (e) {
      if (current.cancelled) throw e;
      // Some captures have empty/garbled extra audio PIDs that can't be muxed;
      // retry with just the main audio track.
      console.warn(`[Transcode] ${label}: retrying with main audio only (${e.message})`);
      await encode(src, cues > 0 ? tmpSrt : null, tmpOut, rec, srcDuration, { allAudio: false });
    }

    // 4. Verify before touching the original
    const out = await probe(tmpOut);
    const v = out.streams?.find((s) => s.codec_type === 'video');
    const outDuration = parseFloat(out.format?.duration || '0');
    if (v?.codec_name !== 'h264') throw new Error(`Output video codec is ${v?.codec_name || 'missing'}`);
    if (srcDuration && outDuration < srcDuration * 0.9) {
      throw new Error(`Output is ${Math.round(outDuration)}s but source is ${Math.round(srcDuration)}s`);
    }

    // 5. Move into place
    const finalPath = buildRecordingPath(rec, '.mkv');
    fs.renameSync(tmpOut, finalPath);
    const size = fs.statSync(finalPath).size;

    if (isDevice) {
      db.prepare(`UPDATE recordings SET local_filepath = ?, local_filesize = ?, transcode_status = 'done' WHERE id = ?`)
        .run(finalPath, size, rec.id);
    } else {
      const orig = rec.filepath;
      db.prepare(`UPDATE recordings SET filepath = ?, filename = ?, filesize = ?, transcode_status = 'done' WHERE id = ?`)
        .run(finalPath, path.basename(finalPath), size, rec.id);
      try { fs.rmSync(orig, { force: true }); } catch {}
    }
    const srcSize = isDevice ? null : rec.filesize;
    console.log(`[Transcode] ${label}: done → ${finalPath} (${(size / 1e9).toFixed(2)} GB` +
      `${srcSize ? `, was ${(srcSize / 1e9).toFixed(2)} GB` : ''})`);
  } catch (e) {
    if (current.cancelled) {
      console.log(`[Transcode] ${label}: cancelled`);
    } else {
      console.error(`[Transcode] ${label}: failed:`, e.message);
      db.prepare(`UPDATE recordings SET transcode_status = 'failed', transcode_error = ? WHERE id = ? AND transcode_status = 'running'`)
        .run(String(e.message).slice(0, 500), rec.id);
    }
  } finally {
    cleanup();
    current = null;
    currentProc = null;
  }
}

// ── Steps ────────────────────────────────────────────────────────────────────

async function download(url, dest) {
  const ac = new AbortController();
  let idle = setTimeout(() => ac.abort(), DOWNLOAD_IDLE_MS);
  const res = await fetch(url, { signal: ac.signal });
  if (!res.ok) { clearTimeout(idle); throw new Error(`Device download failed: ${res.status}`); }
  const total = parseInt(res.headers.get('content-length') || '0', 10);
  let got = 0;
  const meter = new Transform({
    transform(chunk, _enc, cb) {
      got += chunk.length;
      clearTimeout(idle);
      idle = setTimeout(() => ac.abort(), DOWNLOAD_IDLE_MS);
      if (current) current.pct = total ? Math.round((got / total) * 100) : 0;
      cb(null, chunk);
    },
  });
  // Allow cancelTranscode() to abort a download too
  currentProc = { kill: () => ac.abort() };
  try {
    await pipeline(Readable.fromWeb(res.body), meter, fs.createWriteStream(dest));
  } finally {
    clearTimeout(idle);
    currentProc = null;
  }
  if (got === 0) throw new Error('Device download was empty');
  if (total && got < total) throw new Error(`Device download incomplete (${got}/${total} bytes)`);
}

function run(cmd, args, { onStdout } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn('nice', ['-n', NICE, cmd, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    currentProc = proc;
    let stdout = '', stderr = '';
    proc.stdout.on('data', (d) => { stdout += d; onStdout?.(String(d)); if (stdout.length > 1e6) stdout = stdout.slice(-1e5); });
    proc.stderr.on('data', (d) => { stderr += d; if (stderr.length > 1e5) stderr = stderr.slice(-2e4); });
    proc.on('error', reject);
    proc.on('close', (code, signal) => {
      currentProc = null;
      if (code === 0) resolve(stdout);
      else reject(new Error(`${cmd} ${signal ? `killed (${signal})` : `exited ${code}`}: ${stderr.trim().split('\n').slice(-3).join(' | ')}`));
    });
  });
}

async function probe(file) {
  const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name', '-of', 'json', file]);
  return JSON.parse(out);
}

async function probeDuration(file) {
  try { return parseFloat((await probe(file)).format?.duration || '0') || 0; } catch { return 0; }
}

/** Extract CEA-608/708 captions to SRT. Returns the number of cues (0 if none). */
async function extractCaptions(safePath, dest) {
  if (!/^[\w/.-]+$/.test(safePath)) throw new Error(`Unsafe path for caption filter: ${safePath}`);
  try {
    await run('ffmpeg', ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error',
      '-f', 'lavfi', '-i', `movie=${safePath}[out+subcc]`,
      '-map', '0:s', '-c:s', 'srt', dest]);
  } catch (e) {
    console.warn('[Transcode] Caption extraction failed (continuing without SRT):', e.message);
    return 0;
  }
  try { return (fs.readFileSync(dest, 'utf8').match(/-->/g) || []).length; } catch { return 0; }
}

function encode(src, srt, dest, rec, srcDuration, { allAudio }) {
  const args = ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error',
    '-fflags', '+genpts+discardcorrupt', '-analyzeduration', '20M', '-probesize', '20M',
    '-i', src];
  if (srt) args.push('-i', srt);
  args.push('-map', '0:v:0', '-map', allAudio ? '0:a?' : '0:a:0?');
  if (srt) args.push('-map', '1:0');
  args.push(
    // Deinterlace only frames flagged interlaced (1080i/480i); progressive passes through
    '-vf', 'yadif=mode=0:deint=interlaced',
    '-c:v', 'libx264', '-preset', PRESET, '-crf', CRF, '-pix_fmt', 'yuv420p',
    // Don't embed A/53 captions in the H.264 stream: ffmpeg loses most caption
    // data from interlaced MPEG-2 (per-field/repeated-field CC), so the embedded
    // track would be fragmentary. The SRT track extracted from the source is complete.
    '-a53cc', '0',
    '-c:a', 'copy',             // keep every audio track as broadcast (AC-3, incl. 5.1)
  );
  if (srt) {
    args.push('-c:s', 'srt', '-metadata:s:s:0', 'language=eng', '-metadata:s:s:0', 'title=Closed Captions');
  }
  args.push(
    '-metadata', `title=${rec.title}${rec.subtitle ? ` - ${rec.subtitle}` : ''}`,
    ...(rec.description ? ['-metadata', `description=${rec.description}`] : []),
    '-max_muxing_queue_size', '4096',
    '-progress', 'pipe:1', '-nostats',
    '-f', 'matroska', dest,
  );
  return run('ffmpeg', args, {
    onStdout: (chunk) => {
      const m = chunk.match(/out_time_us=(\d+)/g);
      if (m && srcDuration && current) {
        const us = parseInt(m[m.length - 1].split('=')[1], 10);
        current.pct = Math.min(99, Math.round((us / 1e6 / srcDuration) * 100));
      }
    },
  });
}
