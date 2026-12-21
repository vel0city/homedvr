/**
 * Sync recorded episodes from the HDHomeRun device into the local DB.
 *
 * The device uses a two-level structure (series groups → episodes); listDeviceRecordings()
 * in device.js handles the flattening. Each episode has:
 *   PlayURL       — stream URL used both as filepath and to derive a unique device ID
 *   RecordStartTime / RecordEndTime — actual recorded timestamps (may differ from air time)
 *   EpisodeNumber — "S01E01" format string
 *   ImageURL      — cover art, seeded into artwork_cache to skip the TVMaze lookup
 */
import { listDeviceRecordings } from './device.js';
import { listUpcoming, listRules } from './hdhr-dvr.js';
import { reconcileSeriesRules } from './manager.js';
import { queueSeriesSync } from './transcode-queue.js';
import { getDb, transaction } from '../db.js';

const SYNC_INTERVAL_MS = 5 * 60 * 1000;
let lastSyncMs = 0;

/** Extract the opaque device ID from a PlayURL query param. */
function extractDeviceId(playUrl) {
  if (!playUrl) return null;
  try { return new URL(playUrl).searchParams.get('id'); } catch { return null; }
}

/** Parse "S01E01" → { season: 1, episode: 1 }. Returns nulls when format is absent. */
function parseEpisodeNumber(str) {
  if (!str) return { season: null, episode: null };
  const m = String(str).match(/S(\d+)E(\d+)/i);
  if (!m) return { season: null, episode: null };
  return { season: parseInt(m[1], 10), episode: parseInt(m[2], 10) };
}

export async function syncDeviceRecordings({ force = false } = {}) {
  if (!force && Date.now() - lastSyncMs < SYNC_INTERVAL_MS) return null;

  let episodes;
  try {
    episodes = await listDeviceRecordings();
  } catch (e) {
    // Never treat a failed listing as "nothing on the device" — that would mark
    // every imported recording as deleted. Skip this sync and try again later.
    console.warn('[DeviceSync] Skipping sync, could not list device recordings:', e.message);
    return null;
  }

  if (!Array.isArray(episodes)) {
    console.warn('[DeviceSync] Unexpected response from device storage');
    return null;
  }

  const db = getDb();
  const now = Math.floor(Date.now() / 1000);

  // Remove stale records from the old sync that used wrong IDs (pre-fix)
  db.prepare(`DELETE FROM recordings WHERE device_recording_id = 'undefined'`).run();

  // Pre-seed artwork cache from device ImageURLs (INSERT OR IGNORE won't overwrite existing)
  for (const ep of episodes) {
    if (ep.ImageURL && ep.Title) {
      db.prepare(`
        INSERT OR IGNORE INTO artwork_cache (title, url, fetched_at) VALUES (?, ?, ?)
      `).run(ep.Title, ep.ImageURL, now);
    }
  }

  // Build set of live device IDs
  const liveIds = new Set(
    episodes.map((ep) => extractDeviceId(ep.PlayURL)).filter(Boolean)
  );

  // Existing DB rows previously imported from the device
  const dbDeviceRows = db
    .prepare(`SELECT id, device_recording_id FROM recordings
              WHERE device_recording_id IS NOT NULL AND status != 'deleted'`)
    .all();
  const dbIdMap = new Map(dbDeviceRows.map((r) => [r.device_recording_id, r.id]));

  let imported = 0, updated = 0, removed = 0;

  transaction(() => {
    for (const ep of episodes) {
      const deviceId = extractDeviceId(ep.PlayURL);
      if (!deviceId) continue;

      const { season, episode } = parseEpisodeNumber(ep.EpisodeNumber);
      const startTime = ep.RecordStartTime ?? ep.StartTime ?? 0;
      const endTime   = ep.RecordEndTime   ?? ep.EndTime   ?? 0;

      if (dbIdMap.has(deviceId)) {
        const dbId = dbIdMap.get(deviceId);
        const row = db.prepare('SELECT status FROM recordings WHERE id = ?').get(dbId);
        if (ep.SeriesID) {
          db.prepare('UPDATE recordings SET hdhr_series_id = ? WHERE id = ? AND hdhr_series_id IS NULL')
            .run(ep.SeriesID, dbId);
        }
        if (row && row.status !== 'completed') {
          db.prepare(`UPDATE recordings SET status = 'completed', filepath = ? WHERE id = ?`)
            .run(ep.PlayURL, dbId);
          updated++;
        }
      } else {
        db.prepare(`
          INSERT INTO recordings
            (title, subtitle, description, channel_guide_number, channel_name,
             start_time, end_time, duration, filepath, filename, status,
             device_recording_id, season, episode, hdhr_series_id)
          VALUES
            (@title, @subtitle, @description, @channel_guide_number, @channel_name,
             @start_time, @end_time, @duration, @filepath, @filename, 'completed',
             @device_recording_id, @season, @episode, @hdhr_series_id)
        `).run({
          title:                ep.Title         || 'Unknown',
          subtitle:             ep.EpisodeTitle  || null,
          description:          ep.Synopsis      || null,
          channel_guide_number: ep.ChannelNumber || null,
          channel_name:         ep.ChannelName   || null,
          start_time:           startTime,
          end_time:             endTime,
          duration:             endTime - startTime,
          filepath:             ep.PlayURL       || null,
          filename:             ep.Filename      || null,
          device_recording_id:  deviceId,
          season:               season,
          episode:              episode,
          hdhr_series_id:       ep.SeriesID      || null,
        });
        imported++;
      }
    }

    // Mark recordings no longer on the device as deleted — unless we hold a local
    // copy, in which case the row becomes a plain local recording.
    for (const [deviceId, dbId] of dbIdMap) {
      if (!liveIds.has(deviceId)) {
        const local = db.prepare('SELECT local_filepath, local_filesize FROM recordings WHERE id = ?').get(dbId);
        if (local?.local_filepath) {
          db.prepare(`UPDATE recordings SET filepath = local_filepath, filesize = local_filesize,
                      filename = ?, device_recording_id = NULL, local_filepath = NULL, local_filesize = NULL
                      WHERE id = ?`).run(local.local_filepath.split('/').pop(), dbId);
        } else {
          db.prepare(`UPDATE recordings SET status = 'deleted' WHERE id = ?`).run(dbId);
        }
        removed++;
      }
    }
  });

  // Link device recordings to local series rules by SiliconDust SeriesID
  db.prepare(`
    UPDATE recordings
    SET series_rule_id = (SELECT id FROM series_rules s WHERE s.hdhr_series_id = recordings.hdhr_series_id)
    WHERE device_recording_id IS NOT NULL AND series_rule_id IS NULL AND hdhr_series_id IS NOT NULL
  `).run();

  lastSyncMs = Date.now();
  console.log(
    `[DeviceSync] ${episodes.length} episodes — ` +
    `${imported} imported, ${updated} status-fixed, ${removed} removed`
  );

  // Queue newly finished episodes of series with "save to server" enabled
  try {
    queueSeriesSync();
  } catch (e) {
    console.warn('[DeviceSync] Local sync queueing failed:', e.message);
  }

  // Push any series rules not yet on the DVR, then mirror the upcoming schedule.
  // Failures here are logged but don't invalidate the recorded-files sync above.
  try {
    await reconcileSeriesRules();
  } catch (e) {
    console.warn('[DeviceSync] Series rule reconcile failed:', e.message);
  }
  let upcoming = null;
  try {
    upcoming = await syncUpcomingRecordings();
  } catch (e) {
    console.warn('[DeviceSync] Upcoming recordings sync failed:', e.message);
  }

  return { total: episodes.length, imported, updated, removed, upcoming };
}

/**
 * Mirror SiliconDust's upcoming_recordings list into the recordings table as
 * 'scheduled' (or 'recording', if airing now) rows tagged with hdhr_rule_id.
 * Rows are matched by (rule, channel, start time) so IDs stay stable across syncs;
 * rows no longer in the list are removed (finished ones get imported from
 * recorded_files instead).
 */
export async function syncUpcomingRecordings() {
  const items = await listUpcoming();
  const db = getDb();
  const now = Math.floor(Date.now() / 1000);

  // Map a device airing back to a local series rule: by cloud rule ID (cloud
  // series mode), else by SiliconDust SeriesID + channel (one-time mode, or
  // one-time rules created in the HDHomeRun app).
  const ruleMap = new Map(
    db.prepare('SELECT id, hdhr_rule_id FROM series_rules WHERE hdhr_rule_id IS NOT NULL').all()
      .map((r) => [r.hdhr_rule_id, r.id])
  );
  const seriesRules = db
    .prepare('SELECT id, hdhr_series_id, channel_guide_number FROM series_rules WHERE hdhr_series_id IS NOT NULL')
    .all();
  const localRuleFor = (it) => ruleMap.get(String(it.RecordingRuleID))
    ?? seriesRules.find((s) => s.hdhr_series_id === it.SeriesID
      && (!s.channel_guide_number || s.channel_guide_number === it.ChannelNumber))?.id
    ?? null;

  const existing = db
    .prepare(`SELECT id, hdhr_rule_id, channel_guide_number, start_time, end_time FROM recordings
              WHERE hdhr_rule_id IS NOT NULL AND device_recording_id IS NULL
                AND status IN ('scheduled','recording')`)
    .all();
  const key = (ruleId, ch, start) => `${ruleId}|${ch}|${start}`;
  const seenKeys = new Set(items.map((it) => key(String(it.RecordingRuleID), it.ChannelNumber, it.StartTime)));

  // A row missing from the upcoming list is NOT necessarily gone: the list is
  // capped at 100 items and can lag right after a push. Only drop rows whose
  // airing has ended, or whose rule no longer exists on SiliconDust. Otherwise
  // applySeriesRules would see no row and re-push the airing every sync.
  const missingFuture = existing.filter(
    (r) => !seenKeys.has(key(r.hdhr_rule_id, r.channel_guide_number, r.start_time)) && r.end_time > now
  );
  const liveRuleIds = missingFuture.length
    ? new Set((await listRules()).map((r) => String(r.RecordingRuleID)))
    : new Set();
  const existingMap = new Map(existing.map((r) => [key(r.hdhr_rule_id, r.channel_guide_number, r.start_time), r.id]));
  const seen = new Set();
  let added = 0, removed = 0;

  transaction(() => {
    for (const it of items) {
      if (it.RecordingRuleExt === 'DeletedDontRerecord') continue;
      const ruleId = String(it.RecordingRuleID);
      const { season, episode } = parseEpisodeNumber(it.EpisodeNumber);
      const recStart = it.RecordStartTime ?? it.StartTime;
      const recEnd = it.RecordEndTime ?? it.EndTime;
      const status = recStart <= now && now < recEnd ? 'recording' : 'scheduled';
      const k = key(ruleId, it.ChannelNumber, it.StartTime);
      seen.add(k);

      if (existingMap.has(k)) {
        db.prepare('UPDATE recordings SET status = ?, end_time = ?, series_rule_id = COALESCE(series_rule_id, ?) WHERE id = ?')
          .run(status, it.EndTime, localRuleFor(it), existingMap.get(k));
      } else {
        db.prepare(`
          INSERT INTO recordings
            (title, subtitle, description, channel_guide_number, channel_name,
             start_time, end_time, status, series_rule_id, season, episode,
             hdhr_rule_id, hdhr_series_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(it.Title || 'Unknown', it.EpisodeTitle || null, it.Synopsis || null,
          it.ChannelNumber || null, it.ChannelName || null, it.StartTime, it.EndTime, status,
          localRuleFor(it), season, episode, ruleId, it.SeriesID || null);
        added++;
      }
    }

    for (const r of existing) {
      if (seen.has(key(r.hdhr_rule_id, r.channel_guide_number, r.start_time))) continue;
      const ended = r.end_time <= now;
      if (ended || !liveRuleIds.has(r.hdhr_rule_id)) {
        db.prepare('DELETE FROM recordings WHERE id = ?').run(r.id);
        removed++;
      }
    }
  });

  console.log(`[DeviceSync] Upcoming: ${items.length} on DVR — ${added} added, ${removed} removed`);
  return { total: items.length, added, removed };
}
