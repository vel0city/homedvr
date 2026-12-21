import { asyncRouter } from './async-router.js';
import path from 'path';
import fs from 'fs';
import { getDb } from '../db.js';
import {
  scheduleOneOff, cancelRecording, applySeriesRules, pushSeriesRule, clearSeriesAirings,
} from '../recordings/manager.js';
import * as dvr from '../recordings/hdhr-dvr.js';
import { syncUpcomingRecordings } from '../recordings/device-sync.js';
import { getActiveRecordings } from '../recordings/ffmpeg.js';
import { syncDeviceRecordings } from '../recordings/device-sync.js';
import {
  enqueueTranscode, cancelTranscode, transcodeProgress, queueSeriesSync, dequeueSeriesSync,
} from '../recordings/transcode-queue.js';
import {
  ensureRecordingSession, touchRecordingSession, hlsDirForRecording,
  QUALITY_PRESETS, DEFAULT_QUALITY,
} from '../transcoder.js';

function parseQuality(q) {
  return (q && q in QUALITY_PRESETS) ? q : DEFAULT_QUALITY;
}

const RECORDINGS_DIR = path.resolve(process.env.RECORDINGS_DIR || './recordings');
const router = asyncRouter();

// GET /api/recordings  — list all recordings
router.get('/', (req, res) => {
  const { status } = req.query;
  let sql = 'SELECT * FROM recordings WHERE status != \'deleted\'';
  const params = [];
  if (status) {
    sql += ' AND status = ?';
    params.push(status);
  }
  sql += ' ORDER BY start_time DESC';
  const recordings = getDb().prepare(sql).all(...params);
  // Live progress for the conversion currently running (if any)
  res.json(recordings.map((r) =>
    r.transcode_status === 'running' ? { ...r, transcode_progress: transcodeProgress(r.id) } : r));
});

// POST /api/recordings  — schedule a recording
router.post('/', async (req, res) => {
  const { title, subtitle, description, channel_guide_number, channel_name,
    start_time, end_time, season, episode } = req.body;

  if (!title || !channel_guide_number || !start_time || !end_time) {
    return res.status(400).json({ error: 'title, channel_guide_number, start_time, end_time required' });
  }

  try {
    const id = await scheduleOneOff({ title, subtitle, description, channel_guide_number,
      channel_name, start_time, end_time, season, episode });
    res.status(201).json({ id });
  } catch (e) {
    console.error('[Recordings] Schedule failed:', e.message);
    res.status(502).json({ error: `Could not schedule on HDHomeRun DVR: ${e.message}` });
  }
});

// DELETE /api/recordings/:id  — cancel / delete a recording
router.delete('/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  try {
    const before = getDb().prepare('SELECT status FROM recordings WHERE id = ?').get(id);
    cancelTranscode(id);
    await cancelRecording(id);
    const rec = getDb().prepare('SELECT filepath, local_filepath, hdhr_rule_id, device_recording_id FROM recordings WHERE id = ?').get(id);
    // Delete local files: the recording itself, and any local H.264 copy of a device recording
    for (const f of [rec?.filepath, rec?.local_filepath]) {
      if (f && !/^https?:/.test(f) && fs.existsSync(f)) fs.unlinkSync(f);
    }
    if (rec?.local_filepath) {
      getDb().prepare('UPDATE recordings SET local_filepath = NULL, local_filesize = NULL WHERE id = ?').run(id);
    }
    const wasUpcoming = before?.status === 'scheduled'
      || (rec?.hdhr_rule_id && !rec.device_recording_id);
    if (wasUpcoming) {
      // Cancelled upcoming airing (DVR or local FFmpeg): keep the row as
      // 'cancelled' so series rules treat the slot as handled and don't
      // re-schedule it on the next tick.
    } else {
      getDb().prepare(`UPDATE recordings SET status = 'deleted', filepath = NULL WHERE id = ?`).run(id);
    }
    res.json({ ok: true });
  } catch (e) {
    console.error(`[Recordings] Delete ${id} failed:`, e.message);
    res.status(409).json({ error: e.message });
  }
});

// POST /api/recordings/:id/transcode  — (re)queue H.264 conversion / local sync
router.post('/:id/transcode', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const rec = getDb().prepare('SELECT id, status, local_filepath, device_recording_id, transcode_status FROM recordings WHERE id = ?').get(id);
  if (!rec) return res.status(404).json({ error: 'Recording not found' });
  if (rec.status !== 'completed') return res.status(409).json({ error: 'Only completed recordings can be converted' });
  if (rec.transcode_status === 'done' && (!rec.device_recording_id || rec.local_filepath)) {
    return res.status(409).json({ error: 'Already converted' });
  }
  if (rec.transcode_status === 'done') {
    // Device copy whose local file was removed: allow a fresh sync
    getDb().prepare('UPDATE recordings SET transcode_status = NULL WHERE id = ?').run(id);
  }
  enqueueTranscode(id);
  res.json({ ok: true });
});

// GET /api/recordings/active  — currently recording
router.get('/active', (req, res) => {
  res.json({ recording: getActiveRecordings() });
});

// POST /api/recordings/device-sync  — force immediate sync of device recordings
router.post('/device-sync', async (req, res) => {
  try {
    const result = await syncDeviceRecordings({ force: true });
    if (result === null) {
      return res.status(502).json({ error: 'Device sync skipped: could not list device recordings (see server log)' });
    }
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// --- Recording HLS streaming ---

// GET /api/recordings/:id/hls/:quality/index.m3u8  — start/resume transcoding
router.get('/:id/hls/:quality/index.m3u8', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const quality = parseQuality(req.params.quality);
  const rec = getDb().prepare('SELECT filepath, local_filepath FROM recordings WHERE id = ?').get(id);
  if (!rec) return res.status(404).json({ error: 'Recording not found' });
  // Prefer the local H.264 copy of a device recording (no device round trip)
  const src = rec.local_filepath && fs.existsSync(rec.local_filepath) ? rec.local_filepath : rec.filepath;
  if (!src) return res.status(404).json({ error: 'No file available for this recording' });

  try {
    const dir = await ensureRecordingSession(id, src, quality);
    const playlist = path.join(dir, 'index.m3u8');
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    res.setHeader('Cache-Control', 'no-cache, no-store');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.sendFile(playlist);
  } catch (e) {
    console.error(`[RecStream] ${id}/${quality}:`, e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/recordings/:id/hls/:quality/:segment  — serve a segment
router.get('/:id/hls/:quality/:segment', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const quality = parseQuality(req.params.quality);
  const { segment } = req.params;

  if (!/^[\w%-]+\.ts$/.test(segment)) return res.status(400).end();

  touchRecordingSession(id, quality);

  const segPath = path.join(hlsDirForRecording(id, quality), segment);
  if (!fs.existsSync(segPath)) return res.status(404).end();

  res.setHeader('Content-Type', 'video/mp2t');
  res.setHeader('Cache-Control', 'max-age=3600'); // segments are immutable once written
  res.sendFile(segPath);
});

// --- Series Rules ---

// GET /api/recordings/series
router.get('/series', (req, res) => {
  // One aggregate query for all rules' counts
  const rules = getDb().prepare(`
    SELECT s.*,
      COUNT(CASE WHEN r.status = 'scheduled' THEN 1 END) AS scheduled_count,
      COUNT(CASE WHEN r.status = 'completed' THEN 1 END) AS completed_count,
      COUNT(CASE WHEN r.status = 'completed' AND r.device_recording_id IS NOT NULL
                  AND r.local_filepath IS NOT NULL THEN 1 END) AS saved_local_count,
      COUNT(CASE WHEN r.status = 'completed' AND r.device_recording_id IS NOT NULL
                  AND r.local_filepath IS NULL THEN 1 END) AS device_only_count
    FROM series_rules s
    LEFT JOIN recordings r ON r.series_rule_id = s.id
    GROUP BY s.id
    ORDER BY s.title
  `).all();
  res.json(rules);
});

/** Refresh the Upcoming mirror after a rule change; non-fatal if it fails. */
async function refreshUpcoming() {
  try { await syncUpcomingRecordings(); } catch (e) {
    console.warn('[Recordings] Upcoming refresh failed:', e.message);
  }
}

// POST /api/recordings/series  — create a series rule
router.post('/series', async (req, res) => {
  const { title, channel_guide_number, keep_count, record_new_only,
    padding_before, padding_after, skip_duplicates, priority, sync_local } = req.body;
  if (!title) return res.status(400).json({ error: 'title required' });

  const db = getDb();
  const result = db
    .prepare(`
      INSERT INTO series_rules
        (title, channel_guide_number, keep_count, record_new_only,
         padding_before, padding_after, skip_duplicates, priority, sync_local)
      VALUES
        (@title, @channel_guide_number, @keep_count, @record_new_only,
         @padding_before, @padding_after, @skip_duplicates, @priority, @sync_local)
    `)
    .run({
      title,
      channel_guide_number: channel_guide_number || null,
      keep_count: keep_count ?? 10,
      // Legacy flag: stored as 0; its meaning is folded into skip_duplicates below
      record_new_only: 0,
      padding_before: padding_before ?? 0,
      padding_after: padding_after ?? 0,
      // Older clients send record_new_only (bool or 0/1) instead of skip_duplicates
      skip_duplicates: (skip_duplicates ?? record_new_only) ? 1 : 0,
      priority: priority ?? 5,
      sync_local: sync_local ? 1 : 0,
    });
  if (sync_local) queueSeriesSync();

  const id = result.lastInsertRowid;

  const useDvr = await dvr.isDeviceDvrAvailable();
  if (useDvr && dvr.useCloudSeriesRules()) {
    try {
      const rule = db.prepare('SELECT * FROM series_rules WHERE id = ?').get(id);
      await pushSeriesRule(rule);
      await dvr.syncRecordEngine();
    } catch (e) {
      // Don't keep a local rule that the device will never act on
      db.prepare('DELETE FROM series_rules WHERE id = ?').run(id);
      console.error(`[Recordings] Series rule "${title}" push failed:`, e.message);
      return res.status(502).json({ error: `Could not create rule on HDHomeRun DVR: ${e.message}` });
    }
    await refreshUpcoming();
  } else {
    // Pushes matching airings in the next ~3 days to the DVR (or schedules
    // FFmpeg locally). Per-airing failures are logged and retried by the scheduler.
    try {
      await applySeriesRules({ useDvr });
    } catch (e) {
      // The rule is saved and the scheduler will retry; don't report failure, or the
      // user may re-create the rule and end up with a duplicate.
      console.error(`[Recordings] Series rule "${title}" saved; initial scheduling failed:`, e.message);
      return res.status(201).json({ id, warning: `Rule saved, but scheduling will be retried: ${e.message}` });
    }
  }
  res.status(201).json({ id });
});

// PATCH /api/recordings/series/:id
router.patch('/series/:id', async (req, res) => {
  const { keep_count, record_new_only, channel_guide_number,
    padding_before, padding_after, skip_duplicates, priority, sync_local } = req.body;
  const db = getDb();
  const rule = db.prepare('SELECT * FROM series_rules WHERE id = ?').get(req.params.id);
  if (!rule) return res.status(404).json({ error: 'Series rule not found' });

  const fields = { keep_count, channel_guide_number,
    padding_before, padding_after, priority, sync_local,
    // Legacy record_new_only maps onto skip_duplicates
    skip_duplicates: skip_duplicates ?? record_new_only };
  for (const [col, val] of Object.entries(fields)) {
    if (val === undefined) continue;
    let stored = val;
    if (col === 'skip_duplicates' || col === 'sync_local') stored = val ? 1 : 0;
    if (col === 'channel_guide_number') stored = val || null;
    db.prepare(`UPDATE series_rules SET ${col} = ? WHERE id = ?`).run(stored, req.params.id);
  }

  // "Save to server": queue this series' device episodes not yet stored locally
  // (or drop queued ones when turned off; a conversion already running finishes)
  if (sync_local !== undefined) {
    if (sync_local) queueSeriesSync();
    else dequeueSeriesSync(rule.id);
  }

  // Channel and padding are the settings the DVR rule carries; re-push if they changed
  const dvrFieldsChanged = ['channel_guide_number', 'padding_before', 'padding_after']
    .some((f) => fields[f] !== undefined);
  if (dvrFieldsChanged && !rule.hdhr_rule_id) {
    // Per-airing mode (DVR one-time rules or local FFmpeg): drop this rule's
    // not-yet-started airings and re-schedule them with the new channel/padding.
    // Cancelled airings are kept, so they stay skipped.
    const useDvr = await dvr.isDeviceDvrAvailable();
    try {
      await clearSeriesAirings(rule.id);
      await applySeriesRules({ useDvr });
    } catch (e) {
      console.error(`[Recordings] Series rule ${rule.id} re-schedule failed:`, e.message);
      return res.status(502).json({
        error: `Saved, but re-scheduling airings failed (will retry automatically): ${e.message}`,
      });
    }
  } else if (rule.hdhr_rule_id && dvrFieldsChanged) {
    try {
      const updated = db.prepare('SELECT * FROM series_rules WHERE id = ?').get(req.params.id);
      await pushSeriesRule(updated);
      await dvr.syncRecordEngine();
      await refreshUpcoming();
    } catch (e) {
      console.error(`[Recordings] Series rule ${rule.id} update push failed:`, e.message);
      return res.status(502).json({ error: `Saved locally, but HDHomeRun DVR update failed: ${e.message}` });
    }
  }

  res.json({ ok: true });
});

// DELETE /api/recordings/series/:id
router.delete('/series/:id', async (req, res) => {
  const db = getDb();
  const rule = db.prepare('SELECT * FROM series_rules WHERE id = ?').get(req.params.id);
  if (!rule) return res.json({ ok: true });

  // Cancel this rule's upcoming one-time airings on the DVR
  try {
    await clearSeriesAirings(rule.id);
  } catch (e) {
    console.error(`[Recordings] Series rule ${rule.id} airing cleanup on DVR failed:`, e.message);
    return res.status(502).json({ error: `Could not cancel upcoming airings on HDHomeRun DVR: ${e.message}` });
  }

  if (rule.hdhr_rule_id) {
    try {
      await dvr.deleteRule(rule.hdhr_rule_id);
      await dvr.syncRecordEngine();
    } catch (e) {
      console.error(`[Recordings] Series rule ${rule.id} delete on DVR failed:`, e.message);
      return res.status(502).json({ error: `Could not delete rule on HDHomeRun DVR: ${e.message}` });
    }
    // Drop its mirrored upcoming airings
    db.prepare(`DELETE FROM recordings WHERE hdhr_rule_id = ? AND device_recording_id IS NULL
                AND status IN ('scheduled','recording')`).run(rule.hdhr_rule_id);
  }

  db.prepare('DELETE FROM series_rules WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

export default router;
