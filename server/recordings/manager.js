/**
 * Unified recording manager.
 *
 * When the FLEX 4K has USB storage attached, recordings are scheduled on the
 * HDHomeRun DVR itself, so they happen even if this server is down. If a device
 * request fails we surface/log the error; we never silently fall back to FFmpeg.
 *
 * Series rules are kept in this app. By default (free tier) each matching airing
 * within the next ~3 days is pushed to the device as its own one-time rule; see
 * hdhr-dvr.js for the optional cloud series-rule mode.
 *
 * Local FFmpeg recording is used only when no device storage is attached.
 */
import fs from 'fs';
import { getDb } from '../db.js';
import * as ffmpegRec from './ffmpeg.js';
import * as dvr from './hdhr-dvr.js';
import { getProgramsByTitle } from '../epg/index.js';

/**
 * Push one airing to the device as a one-time rule and record a mirror row
 * (status 'scheduled', hdhr_rule_id set) so it shows in Upcoming immediately.
 * Does NOT sync the record engine; callers batch that. Returns the row id.
 */
async function pushOneTime({ title, subtitle, description, channel_guide_number, channel_name,
  start_time, season, episode, series_rule_id = null, padding_before = 0, padding_after = 0 }) {
  const now = Math.floor(Date.now() / 1000);
  if (start_time > now + dvr.ONE_TIME_WINDOW_SECS) {
    throw new Error('The HDHomeRun DVR free tier only allows scheduling up to 3 days ahead');
  }

  const airing = await dvr.resolveAiring(channel_guide_number, start_time, title);
  const ruleId = await dvr.addOneTimeRule({
    seriesId: airing.seriesId,
    channelGuideNumber: channel_guide_number,
    startTime: airing.startTime,
    paddingBefore: padding_before,
    paddingAfter: padding_after,
  });

  const db = getDb();
  if (series_rule_id) {
    db.prepare('UPDATE series_rules SET hdhr_series_id = ? WHERE id = ? AND hdhr_series_id IS NULL')
      .run(airing.seriesId, series_rule_id);
  }

  const existing = db
    .prepare(`SELECT id FROM recordings WHERE hdhr_rule_id = ? AND status IN ('scheduled','recording')`)
    .get(ruleId);
  if (existing) return existing.id;

  const result = db.prepare(`
    INSERT INTO recordings
      (title, subtitle, description, channel_guide_number, channel_name,
       start_time, end_time, status, series_rule_id, season, episode,
       hdhr_rule_id, hdhr_series_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?, ?, ?)
  `).run(title, subtitle || null, description || null, channel_guide_number,
    channel_name || null, airing.startTime, airing.endTime, series_rule_id,
    season || null, episode || null, ruleId, airing.seriesId);
  return result.lastInsertRowid;
}

/**
 * Schedule a one-off recording: a one-time rule on the device DVR, or a local
 * FFmpeg schedule when no device storage is attached. Returns the row id.
 */
export async function scheduleOneOff(params) {
  if (!(await dvr.isDeviceDvrAvailable())) return scheduleRecording(params);
  const id = await pushOneTime(params);
  await dvr.syncRecordEngine();
  return id;
}

/** Create a local (FFmpeg) recording schedule. Used only without device storage. */
export function scheduleRecording({ title, subtitle, description, channel_guide_number,
  channel_name, start_time, end_time, season, episode, series_rule_id = null }) {
  const db = getDb();
  const existing = db
    .prepare(
      `SELECT id, status FROM recordings
       WHERE channel_guide_number = ? AND start_time = ? AND status NOT IN ('deleted','failed')`
    )
    .get(channel_guide_number, start_time);

  if (existing) {
    // A manual re-schedule of a slot the user previously cancelled re-activates it
    if (existing.status === 'cancelled' && !series_rule_id) {
      db.prepare(`UPDATE recordings SET status = 'scheduled' WHERE id = ?`).run(existing.id);
    }
    return existing.id;
  }

  const result = db
    .prepare(`
      INSERT INTO recordings
        (title, subtitle, description, channel_guide_number, channel_name,
         start_time, end_time, status, series_rule_id, season, episode)
      VALUES
        (@title, @subtitle, @description, @channel_guide_number, @channel_name,
         @start_time, @end_time, 'scheduled', @series_rule_id, @season, @episode)
    `)
    .run({ title, subtitle, description, channel_guide_number, channel_name,
      start_time, end_time, series_rule_id, season: season || null, episode: episode || null });

  return result.lastInsertRowid;
}

/**
 * Cancel a scheduled/in-progress recording, or delete a finished device recording.
 * Throws if the device refuses, so the caller doesn't mark it gone locally while
 * it still exists on the device (the next sync would just re-import it).
 */
export async function cancelRecording(id) {
  const db = getDb();
  const rec = db.prepare('SELECT * FROM recordings WHERE id = ?').get(id);
  if (!rec) throw new Error(`Recording ${id} not found`);

  // Stop FFmpeg if running
  ffmpegRec.stopRecording(id);

  if (rec.device_recording_id) {
    // A finished (or in-progress) recording stored on the device
    await dvr.deleteDeviceRecording(rec.device_recording_id);
  } else if (rec.hdhr_rule_id && ['scheduled', 'recording'].includes(rec.status)) {
    const seriesRule = db
      .prepare('SELECT title FROM series_rules WHERE hdhr_rule_id = ?')
      .get(rec.hdhr_rule_id);
    if (seriesRule) {
      throw new Error(
        `This airing comes from the "${seriesRule.title}" series rule. ` +
        `The HDHomeRun DVR can't skip a single airing; edit or delete the series rule instead.`
      );
    }
    const rules = await dvr.listRules();
    const rule = rules.find((r) => String(r.RecordingRuleID) === rec.hdhr_rule_id);
    if (rule && !rule.DateTimeOnly) {
      throw new Error(
        `This airing comes from a series rule for "${rule.Title}" on the HDHomeRun DVR. ` +
        `Manage it in the HDHomeRun app.`
      );
    }
    if (rule) {
      await dvr.deleteRule(rec.hdhr_rule_id);
      await dvr.syncRecordEngine();
    }
  }

  db.prepare(`UPDATE recordings SET status = 'cancelled' WHERE id = ?`).run(id);
}

/**
 * Push a local series rule to the HDHomeRun DVR (create or update) and store the
 * resulting IDs. Caller is responsible for calling dvr.syncRecordEngine().
 */
export async function pushSeriesRule(rule) {
  const seriesId = rule.hdhr_series_id
    || await dvr.resolveSeriesId(rule.title, rule.channel_guide_number);
  const ruleId = await dvr.upsertSeriesRule({
    seriesId,
    channelGuideNumber: rule.channel_guide_number,
    paddingBefore: rule.padding_before,
    paddingAfter: rule.padding_after,
  });
  getDb()
    .prepare('UPDATE series_rules SET hdhr_series_id = ?, hdhr_rule_id = ? WHERE id = ?')
    .run(seriesId, ruleId, rule.id);
  return { seriesId, ruleId };
}

/**
 * Push any local series rules that aren't on the DVR yet (e.g. created while the
 * device was unreachable). Returns the number pushed.
 */
export async function reconcileSeriesRules() {
  if (!dvr.useCloudSeriesRules()) return 0;
  const db = getDb();
  const pending = db.prepare('SELECT * FROM series_rules WHERE hdhr_rule_id IS NULL').all();
  let pushed = 0;
  for (const rule of pending) {
    try {
      const { seriesId, ruleId } = await pushSeriesRule(rule);
      console.log(`[Manager] Pushed series rule "${rule.title}" to HDHomeRun DVR (series ${seriesId}, rule ${ruleId})`);
      pushed++;
    } catch (e) {
      console.error(`[Manager] Could not push series rule "${rule.title}" to HDHomeRun DVR:`, e.message);
    }
  }
  if (pushed > 0) await dvr.syncRecordEngine();
  return pushed;
}

/**
 * Remove a series rule's not-yet-started airings from the device and the DB
 * (used when the rule is deleted, or edited so airings get re-pushed).
 * Throws on the first device failure.
 */
export async function clearSeriesAirings(seriesRuleId) {
  const db = getDb();

  // Local FFmpeg airings: nothing on the device to undo
  const local = db.prepare(`
    DELETE FROM recordings
    WHERE series_rule_id = ? AND hdhr_rule_id IS NULL AND status = 'scheduled'
  `).run(seriesRuleId).changes;

  const rows = db.prepare(`
    SELECT id, hdhr_rule_id FROM recordings
    WHERE series_rule_id = ? AND hdhr_rule_id IS NOT NULL AND device_recording_id IS NULL
      AND status = 'scheduled'
  `).all(seriesRuleId);
  if (rows.length === 0) return local;

  const live = new Map((await dvr.listRules()).map((r) => [String(r.RecordingRuleID), r]));
  for (const row of rows) {
    const rule = live.get(row.hdhr_rule_id);
    if (rule && rule.DateTimeOnly) await dvr.deleteRule(row.hdhr_rule_id);
    db.prepare('DELETE FROM recordings WHERE id = ?').run(row.id);
  }
  await dvr.syncRecordEngine();
  return local + rows.length;
}

/** Delete a recording entry and optionally its file. */
export function deleteRecording(id, deleteFile = true) {
  const db = getDb();
  const rec = db.prepare('SELECT * FROM recordings WHERE id = ?').get(id);
  if (!rec) throw new Error(`Recording ${id} not found`);

  ffmpegRec.stopRecording(id);

  if (deleteFile && rec.filepath) {
    try {
      if (fs.existsSync(rec.filepath)) fs.unlinkSync(rec.filepath);
    } catch (e) {
      console.warn('[Manager] File delete failed:', e.message);
    }
  }

  db.prepare(`UPDATE recordings SET status = 'deleted', filepath = NULL WHERE id = ?`).run(id);
}

/**
 * Kick off a local FFmpeg recording that is due to start. Device-DVR rows
 * (hdhr_rule_id set) are recorded by the device and never started here.
 */
export async function startRecording(recordingId) {
  const db = getDb();
  const rec = db.prepare('SELECT * FROM recordings WHERE id = ?').get(recordingId);
  if (!rec) return;
  if (rec.status !== 'scheduled' || rec.hdhr_rule_id) return;

  ffmpegRec.startRecording(rec);
}

// Airings that failed to push: key -> retry-after timestamp (ms)
const pushBackoff = new Map();
const PUSH_RETRY_MS = 30 * 60 * 1000;

/**
 * Apply series rules against the local EPG.
 *
 *  - useDvr (device storage attached): push each matching airing within the
 *    free-tier window to the device as a one-time rule. Airings further out are
 *    picked up on later ticks as they enter the window. A cancelled airing stays
 *    cancelled (it blocks re-pushing that slot).
 *  - otherwise: create local FFmpeg schedules.
 *
 * In cloud series-rule mode with a DVR, rules already pushed to SiliconDust are
 * handled there and skipped here.
 */
export async function applySeriesRules({ useDvr = false } = {}) {
  const db = getDb();
  const cloud = useDvr && dvr.useCloudSeriesRules();
  const rules = db
    .prepare(`SELECT * FROM series_rules ${cloud ? 'WHERE hdhr_rule_id IS NULL' : ''}`)
    .all();
  const now = Math.floor(Date.now() / 1000);
  let scheduled = 0, pushed = 0;

  for (const rule of rules) {
    const programs = getProgramsByTitle(rule.title);
    const paddingBefore = (rule.padding_before || 0) * 60; // convert minutes to seconds
    const paddingAfter  = (rule.padding_after  || 0) * 60;

    for (const prog of programs) {
      if (rule.channel_guide_number && prog.channel_guide_number !== rule.channel_guide_number) continue;

      // Skip if same season+episode already in library
      // (skip_duplicates is the only flag; legacy record_new_only is folded into it)
      if (rule.skip_duplicates && prog.season && prog.episode) {
        const dup = db
          .prepare(
            `SELECT id FROM recordings
             WHERE series_rule_id = ? AND season = ? AND episode = ?
               AND status NOT IN ('cancelled','deleted','failed')`
          )
          .get(rule.id, prog.season, prog.episode);
        if (dup) continue;
      }

      const channel = db
        .prepare('SELECT guide_name FROM channels WHERE guide_number = ?')
        .get(prog.channel_guide_number);

      if (useDvr) {
        if (prog.start_time <= now) continue; // already airing/aired
        if (prog.start_time > now + dvr.ONE_TIME_WINDOW_SECS) continue; // not in window yet

        // Already pushed (or deliberately cancelled) for this slot? Guide sources
        // can disagree by a few minutes, so match within ±5 min.
        const exists = db.prepare(`
          SELECT id FROM recordings
          WHERE channel_guide_number = ? AND start_time BETWEEN ? AND ?
            AND hdhr_rule_id IS NOT NULL AND status NOT IN ('deleted','failed')
        `).get(prog.channel_guide_number, prog.start_time - 300, prog.start_time + 300);
        if (exists) continue;

        const key = `${rule.id}|${prog.channel_guide_number}|${prog.start_time}`;
        if ((pushBackoff.get(key) || 0) > Date.now()) continue;

        try {
          await pushOneTime({
            title: prog.title,
            subtitle: prog.subtitle,
            description: prog.description,
            channel_guide_number: prog.channel_guide_number,
            channel_name: channel?.guide_name || prog.channel_guide_number,
            start_time: prog.start_time,
            season: prog.season,
            episode: prog.episode,
            series_rule_id: rule.id,
            padding_before: rule.padding_before,
            padding_after: rule.padding_after,
          });
          pushBackoff.delete(key);
          pushed++;
        } catch (e) {
          pushBackoff.set(key, Date.now() + PUSH_RETRY_MS);
          console.error(
            `[Manager] Could not schedule "${prog.title}" ${prog.channel_guide_number} @ ` +
            `${new Date(prog.start_time * 1000).toLocaleString()} on HDHomeRun DVR (retry in 30 min):`,
            e.message
          );
        }
        continue;
      }

      // Local FFmpeg path: skip if a row already covers this airing on this channel.
      // Matching on coverage (not exact padded start) means changing a rule's padding
      // doesn't create duplicates, and a 'cancelled' row keeps the slot skipped.
      const exists = db
        .prepare(
          `SELECT id FROM recordings
           WHERE channel_guide_number = ? AND start_time <= ? AND end_time >= ?
             AND hdhr_rule_id IS NULL AND status NOT IN ('deleted','failed')`
        )
        .get(prog.channel_guide_number, prog.start_time, prog.end_time);

      if (!exists) {
        scheduleRecording({
          title: prog.title,
          subtitle: prog.subtitle,
          description: prog.description,
          channel_guide_number: prog.channel_guide_number,
          channel_name: channel?.guide_name || prog.channel_guide_number,
          start_time: prog.start_time - paddingBefore,
          end_time: prog.end_time + paddingAfter,
          season: prog.season,
          episode: prog.episode,
          series_rule_id: rule.id,
        });
        scheduled++;
      }
    }
  }

  if (pushed > 0) {
    await dvr.syncRecordEngine();
    console.log(`[Manager] Series rules pushed ${pushed} airing(s) to HDHomeRun DVR`);
  }
  if (scheduled > 0) console.log(`[Manager] Series rules scheduled ${scheduled} new local recording(s)`);
  return scheduled + pushed;
}
