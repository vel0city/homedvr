import { getDb, transaction } from './db.js';

const HOST = process.env.HDHOMERUN_HOST || 'hdhomerun.local';
const BASE_URL = `http://${HOST}`;
const STREAM_PORT = 5004;

let deviceCache = null;
let deviceCacheTime = 0;
const DEVICE_CACHE_TTL = 60_000; // 1 minute

export async function discoverDevice() {
  const now = Date.now();
  if (deviceCache && now - deviceCacheTime < DEVICE_CACHE_TTL) {
    return deviceCache;
  }

  const res = await fetch(`${BASE_URL}/discover.json`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`Device discovery failed: ${res.status}`);
  deviceCache = await res.json();
  deviceCacheTime = now;
  return deviceCache;
}

export async function getLineup() {
  const res = await fetch(`${BASE_URL}/lineup.json?show=found`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Lineup fetch failed: ${res.status}`);
  return res.json();
}

export async function getLineupStatus() {
  const res = await fetch(`${BASE_URL}/lineup_status.json`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`Lineup status failed: ${res.status}`);
  return res.json();
}

/** Refresh channels in the DB from the device lineup. Returns the channel list. */
export async function syncChannels() {
  const lineup = await getLineup();
  const db = getDb();

  const upsert = db.prepare(`
    INSERT INTO channels (guide_number, guide_name, stream_url, hd)
    VALUES (@guide_number, @guide_name, @stream_url, @hd)
    ON CONFLICT(guide_number) DO UPDATE SET
      guide_name = excluded.guide_name,
      stream_url = excluded.stream_url,
      hd = excluded.hd,
      updated_at = unixepoch()
  `);

  const channels = lineup.map((ch) => ({
    guide_number: ch.GuideNumber,
    guide_name: ch.GuideName,
    stream_url: ch.URL,
    hd: ch.HD ? 1 : 0,
  }));

  transaction(() => {
    for (const ch of channels) upsert.run(ch);
  });
  return getChannels();
}

export function getChannels() {
  return getDb()
    .prepare(
      `SELECT * FROM channels WHERE hidden = 0
       ORDER BY CAST(guide_number AS REAL)`
    )
    .all();
}

export function getChannel(guideNumber) {
  return getDb()
    .prepare('SELECT * FROM channels WHERE guide_number = ?')
    .get(guideNumber);
}

/** Returns the MPEG-TS stream URL for a channel (via the device directly). */
export function getStreamUrl(guideNumber) {
  const ch = getChannel(guideNumber);
  if (!ch) throw new Error(`Channel ${guideNumber} not found`);
  return ch.stream_url;
}

/** Check if device has storage attached (FLEX 4K + USB). */
export async function getDeviceStorage() {
  try {
    const device = await discoverDevice();
    return device.StorageURL || null;
  } catch {
    return null;
  }
}
