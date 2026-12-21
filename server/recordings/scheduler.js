import cron from 'node-cron';
import { getDb } from '../db.js';
import { startRecording, applySeriesRules } from './manager.js';
import { isDeviceDvrAvailable } from './hdhr-dvr.js';
import { startEpgRefresh } from '../epg/index.js';
import { syncDeviceRecordings } from './device-sync.js';
import { initTranscodeQueue } from './transcode-queue.js';

const LEAD_TIME = 30; // seconds before scheduled start to begin recording

export function startScheduler() {
  // FFmpeg recordings live only in this process's memory. Any row still marked
  // 'recording' without a device ID at boot is left over from a previous run,
  // and nothing will ever complete it, so mark it failed.
  const orphaned = getDb()
    .prepare(
      `UPDATE recordings SET status = 'failed'
       WHERE status = 'recording' AND device_recording_id IS NULL AND hdhr_rule_id IS NULL`
    )
    .run();
  if (orphaned.changes > 0) {
    console.warn(`[Scheduler] Marked ${orphaned.changes} orphaned FFmpeg recording(s) from a previous run as failed`);
  }

  // Resume/queue H.264 conversions (local captures + series synced from the device)
  initTranscodeQueue();

  // Apply series rules and start due recordings every minute
  cron.schedule('* * * * *', tick);

  // Initial run shortly after startup; force device sync on first tick
  setTimeout(() => {
    syncDeviceRecordings({ force: true }).catch(() => {});
    tick();
  }, 5000);

  // Start EPG refresh cycle
  startEpgRefresh();

  console.log('[Scheduler] Started');
}

let ticking = false;

async function tick() {
  if (ticking) return; // previous tick still pushing to the DVR
  ticking = true;
  try {
    // With device storage, matching airings are pushed to the HDHomeRun DVR as
    // one-time rules; otherwise local FFmpeg schedules are created.
    await applySeriesRules({ useDvr: await isDeviceDvrAvailable() });
    await startDueRecordings();
    markCompletedRecordings();
    await syncDeviceRecordings(); // rate-limited internally to every 5 min
  } catch (e) {
    console.error('[Scheduler] Tick failed:', e.message);
  } finally {
    ticking = false;
  }
}

async function startDueRecordings() {
  const now = Math.floor(Date.now() / 1000);
  const db = getDb();

  // Anything whose airing already ended (e.g. server was down) is missed. Starting
  // it now would just capture whatever is currently on the channel. Mark it failed
  // so series rules can pick up a later airing of the same episode.
  const missed = db
    .prepare(
      `UPDATE recordings SET status = 'failed'
       WHERE status = 'scheduled' AND end_time <= ? AND hdhr_rule_id IS NULL`
    )
    .run(now);
  if (missed.changes > 0) {
    console.warn(`[Scheduler] Marked ${missed.changes} missed recording(s) as failed (airing already ended)`);
  }

  const due = db
    .prepare(
      `SELECT id FROM recordings
       WHERE status = 'scheduled' AND start_time <= ? AND end_time > ? AND hdhr_rule_id IS NULL`
    )
    .all(now + LEAD_TIME, now);

  for (const { id } of due) {
    try {
      await startRecording(id);
    } catch (e) {
      console.error(`[Scheduler] Failed to start recording ${id}:`, e.message);
    }
  }
}

function markCompletedRecordings() {
  const now = Math.floor(Date.now() / 1000);
  const db = getDb();

  // Mark device-delegated recordings as complete when their end time passes
  db.prepare(
    `UPDATE recordings
     SET status = 'completed'
     WHERE status = 'recording' AND device_recording_id IS NOT NULL AND end_time < ?`
  ).run(now);
}
