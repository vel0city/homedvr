import ffmpeg from 'fluent-ffmpeg';
import path from 'path';
import fs from 'fs';
import { getDb } from '../db.js';
import { enqueueTranscode } from './transcode-queue.js';

import { RECORDINGS_DIR } from '../paths.js';
export { RECORDINGS_DIR };

// Map of recordingId -> ffmpeg command (for cancellation)
const activeProcesses = new Map();

/**
 * Sanitize a string for use as a file or folder name. Leading dots are stripped
 * so a title can never become "." or ".." (which would escape RECORDINGS_DIR when
 * used as a series folder) or a hidden file.
 */
export function sanitizeFilename(str) {
  const clean = String(str ?? '')
    .replace(/[^\w\s\-().]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+/, '')
    .slice(0, 80)
    .trim();
  return clean || 'Untitled';
}

/** Local-time "YYYY-MM-DD HHMM" for filenames. */
function stamp(unixSecs) {
  const d = new Date(unixSecs * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}`;
}

/**
 * Return `candidate`, or `candidate (2)`, `(3)`… if that path already exists on
 * disk or belongs to another non-deleted recording. ffmpeg runs with -y, so a
 * reused path would silently overwrite another recording (and deleting either
 * row would delete both videos).
 */
function uniquePath(candidate, recordingId) {
  const db = getDb();
  const taken = (p) => fs.existsSync(p) || !!db
    .prepare(`SELECT 1 FROM recordings WHERE (filepath = ? OR local_filepath = ?) AND id != ? AND status != 'deleted'`)
    .get(p, p, recordingId);
  if (!taken(candidate)) return candidate;
  const { dir, name, ext } = path.parse(candidate);
  for (let n = 2; ; n++) {
    const p = path.join(dir, `${name} (${n})${ext}`);
    if (!taken(p)) return p;
  }
}

/**
 * Build a unique path for a recording file (default .ts; the transcode queue
 * uses .mkv) and ensure its directory exists. Episodic shows go in a per-series
 * folder as "Title SxxEyy"; others as "Title YYYY-MM-DD HHMM".
 */
export function buildRecordingPath(recording, ext = '.ts') {
  const { id, title, season, episode, start_time } = recording;

  if (season && episode) {
    const filename = `${sanitizeFilename(title)} S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}${ext}`;
    const seriesDir = path.join(RECORDINGS_DIR, sanitizeFilename(title));
    fs.mkdirSync(seriesDir, { recursive: true });
    return uniquePath(path.join(seriesDir, filename), id);
  }

  // Include the start time: a show without S/E can air several times a day
  fs.mkdirSync(RECORDINGS_DIR, { recursive: true });
  return uniquePath(path.join(RECORDINGS_DIR, `${sanitizeFilename(title)} ${stamp(start_time)}${ext}`), id);
}

export function startRecording(recording) {
  const { id, channel_guide_number } = recording;

  if (activeProcesses.has(id)) {
    console.warn(`[FFmpeg] Recording ${id} already in progress`);
    return;
  }

  const db = getDb();
  const channel = db.prepare('SELECT stream_url FROM channels WHERE guide_number = ?').get(channel_guide_number);
  if (!channel) {
    console.error(`[FFmpeg] Channel ${channel_guide_number} not found`);
    db.prepare(`UPDATE recordings SET status = 'failed' WHERE id = ?`).run(id);
    return;
  }

  const filepath = buildRecordingPath(recording);
  db.prepare(`UPDATE recordings SET status = 'recording', filepath = ?, filename = ? WHERE id = ?`).run(
    filepath,
    path.basename(filepath),
    id
  );

  console.log(`[FFmpeg] Starting recording ${id}: "${recording.title}" -> ${filepath}`);

  // If starting late (e.g. after a restart mid-airing), only record until end_time
  // instead of overrunning into the next program.
  const now = Math.floor(Date.now() / 1000);
  const duration = recording.end_time - Math.max(recording.start_time, now);
  if (duration <= 0) {
    console.warn(`[FFmpeg] Recording ${id} airing already ended; not starting`);
    db.prepare(`UPDATE recordings SET status = 'failed' WHERE id = ?`).run(id);
    return;
  }

  const proc = ffmpeg(channel.stream_url)
    .inputOptions(['-t', String(duration)])
    .outputOptions([
      '-c copy',       // copy streams without re-encoding
      '-map 0',        // include all streams
    ])
    .output(filepath)
    .on('start', (cmd) => console.log(`[FFmpeg] ${id} command: ${cmd}`))
    .on('error', (err) => {
      activeProcesses.delete(id);
      // stopRecording() kills ffmpeg with SIGTERM, which fluent-ffmpeg reports as an
      // error. Only mark failed if the row is still 'recording', so a deliberate
      // cancel/delete keeps the status the caller set.
      const r = db.prepare(`UPDATE recordings SET status = 'failed' WHERE id = ? AND status = 'recording'`).run(id);
      if (r.changes > 0) console.error(`[FFmpeg] Recording ${id} error:`, err.message);
      else console.log(`[FFmpeg] Recording ${id} stopped`);
    })
    .on('end', () => {
      console.log(`[FFmpeg] Recording ${id} completed`);
      activeProcesses.delete(id);
      let size = null;
      try { size = fs.statSync(filepath).size; } catch (e) {
        // A throw here would be an uncaught exception in an event handler (crash)
        console.error(`[FFmpeg] Recording ${id} finished but file is missing:`, e.message);
        db.prepare(`UPDATE recordings SET status = 'failed' WHERE id = ? AND status = 'recording'`).run(id);
        return;
      }
      const r = db.prepare(
        `UPDATE recordings SET status = 'completed', filesize = ?, duration = ? WHERE id = ? AND status = 'recording'`
      ).run(size, duration, id);
      if (r.changes > 0) {
        enforceKeepCount(recording);
        // Convert the raw MPEG-2 capture to H.264 MKV in the background
        enqueueTranscode(id);
      }
    });

  proc.run();
  activeProcesses.set(id, proc);
}

export function stopRecording(recordingId) {
  const proc = activeProcesses.get(recordingId);
  if (!proc) return false;
  console.log(`[FFmpeg] Stopping recording ${recordingId}`);
  proc.kill('SIGTERM');
  activeProcesses.delete(recordingId);
  return true;
}

export function isRecording(recordingId) {
  return activeProcesses.has(recordingId);
}

export function getActiveRecordings() {
  return [...activeProcesses.keys()];
}

/** After a series recording completes, prune old episodes beyond keep_count. */
function enforceKeepCount(recording) {
  if (!recording.series_rule_id) return;
  const db = getDb();
  const rule = db.prepare('SELECT keep_count FROM series_rules WHERE id = ?').get(recording.series_rule_id);
  if (!rule) return;

  const completed = db
    .prepare(
      `SELECT id, filepath FROM recordings
       WHERE series_rule_id = ? AND status = 'completed'
       ORDER BY start_time DESC`
    )
    .all(recording.series_rule_id);

  if (completed.length > rule.keep_count) {
    const toDelete = completed.slice(rule.keep_count);
    for (const rec of toDelete) {
      if (rec.filepath && fs.existsSync(rec.filepath)) {
        fs.unlinkSync(rec.filepath);
        console.log(`[FFmpeg] Pruned old recording: ${rec.filepath}`);
      }
      db.prepare(`UPDATE recordings SET status = 'deleted', filepath = NULL WHERE id = ?`).run(rec.id);
    }
  }
}
