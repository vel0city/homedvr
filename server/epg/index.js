import path from 'path';
import fs from 'fs';
import { importXmltvFile, importXmltvString } from './xmltv.js';
import { fetchSchedulesDirect } from './schedulesdirect.js';
import { fetchHdhrGuide, HDHR_GUIDE_INTERVAL_MS } from './hdhomerun-guide.js';
import { getDb } from '../db.js';

const XMLTV_FILE = process.env.XMLTV_FILE || './xmltv.xml';
const EPG_REFRESH_INTERVAL = parseInt(process.env.EPG_REFRESH_INTERVAL || '60', 10);

// Rate-limit HDHR guide fetches per SiliconDust's guidance (20–28 h, randomised)
let lastHdhrFetchMs = 0;

let refreshTimer = null;

export function startEpgRefresh() {
  refresh();
  refreshTimer = setInterval(refresh, EPG_REFRESH_INTERVAL * 60_000);
}

export function stopEpgRefresh() {
  if (refreshTimer) clearInterval(refreshTimer);
}

async function refresh() {
  // 1. Schedules Direct (highest priority, requires explicit config)
  const hasSD = process.env.SD_USERNAME && process.env.SD_PASSWORD_SHA1 && process.env.SD_LINEUP;
  if (hasSD) {
    try {
      await fetchSchedulesDirect();
      return;
    } catch (e) {
      console.error('[EPG] Schedules Direct failed, trying next source:', e.message);
    }
  }

  // 2. XMLTV file (if the file exists on disk)
  const xmltvPath = path.resolve(XMLTV_FILE);
  if (fs.existsSync(xmltvPath)) {
    try {
      await importXmltvFile(xmltvPath);
      return;
    } catch (e) {
      console.error('[EPG] XMLTV file import failed, trying next source:', e.message);
    }
  }

  // 3. HDHomeRun free guide API — automatic fallback, no config needed.
  //    Uses DeviceAuth from the device's discover.json (no account required).
  //    SiliconDust provides 2 days of data; respect their 20–28 h refresh window.
  if (Date.now() - lastHdhrFetchMs >= HDHR_GUIDE_INTERVAL_MS || lastHdhrFetchMs === 0) {
    try {
      const xml = await fetchHdhrGuide();
      await importXmltvString(xml);
      lastHdhrFetchMs = Date.now();
    } catch (e) {
      console.error('[EPG] HDHR guide API failed:', e.message);
    }
  } else {
    const nextInMin = Math.round((lastHdhrFetchMs + HDHR_GUIDE_INTERVAL_MS - Date.now()) / 60_000);
    console.log(`[EPG] HDHR guide fetch rate-limited — next in ~${nextInMin} min`);
  }
}

/** Trigger a manual refresh and return result. */
export async function triggerRefresh() {
  // Manual refresh bypasses the HDHR rate limit
  lastHdhrFetchMs = 0;
  return refresh();
}

/** Get programs for a time window across all (or specific) channels. */
export function getProgramsInWindow(startTs, endTs, guideNumbers = null) {
  const db = getDb();
  let sql = `
    SELECT p.*, c.guide_name as channel_name
    FROM programs p
    LEFT JOIN channels c ON c.guide_number = p.channel_guide_number
    WHERE p.end_time > ? AND p.start_time < ?
  `;
  const params = [startTs, endTs];

  if (guideNumbers && guideNumbers.length > 0) {
    sql += ` AND p.channel_guide_number IN (${guideNumbers.map(() => '?').join(',')})`;
    params.push(...guideNumbers);
  }

  sql += ' ORDER BY p.channel_guide_number, p.start_time';
  return db.prepare(sql).all(...params);
}

/** Get the current/upcoming program on a channel. */
export function getCurrentProgram(guideNumber) {
  const now = Math.floor(Date.now() / 1000);
  return getDb()
    .prepare(
      `SELECT * FROM programs
       WHERE channel_guide_number = ? AND end_time > ? AND start_time <= ?
       ORDER BY start_time ASC LIMIT 1`
    )
    .get(guideNumber, now, now);
}

/** Get programs matching a title (for series rule evaluation). */
export function getProgramsByTitle(title, fromTs = null) {
  const db = getDb();
  const from = fromTs || Math.floor(Date.now() / 1000);
  return db
    .prepare(
      `SELECT * FROM programs
       WHERE lower(title) = lower(?) AND start_time >= ?
       ORDER BY start_time ASC`
    )
    .all(title, from);
}
