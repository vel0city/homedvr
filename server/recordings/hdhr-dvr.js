/**
 * HDHomeRun DVR (record engine) integration via SiliconDust's cloud API.
 *
 * The FLEX 4K does not accept recording requests directly. Instead:
 *   1. Recording rules live in SiliconDust's cloud, keyed by the device's DeviceAuth
 *      and SiliconDust's own SeriesID (not the XMLTV program/series IDs).
 *   2. After any rule change, the client tells the device's record engine to sync.
 *   3. The device then schedules and records on its own — this server does not need
 *      to be running at air time.
 *
 * Docs: https://github.com/Silicondust/documentation/wiki
 *   Guide API Recording Rules, Guide API Upcoming Recordings, Guide API Search,
 *   Guide API Guide, Tuner API Recording Rule Sync, Old Deleting Recordings.
 */
import { discoverDevice } from '../hdhomerun.js';

const API = 'https://api.hdhomerun.com/api';
const TIMEOUT_MS = 15_000;

/**
 * Without a paid HDHomeRun DVR subscription, SiliconDust accepts series rules but
 * the device never schedules them. One-time ("record this airing") rules work
 * for free, up to 3 days ahead. So by default the app keeps series rules locally
 * and pushes a one-time device rule per matching airing inside that window.
 *
 * Set HDHR_DVR_SERIES_RULES=1 (with a subscription) to push real series rules
 * to SiliconDust instead.
 */
export function useCloudSeriesRules() {
  return process.env.HDHR_DVR_SERIES_RULES === '1';
}

// Free-tier one-time rules can be at most 3 days ahead; keep an hour of margin.
export const ONE_TIME_WINDOW_SECS = 3 * 24 * 3600 - 3600;

// SiliconDust limits (seconds)
const MAX_START_PADDING = 3600;
const MAX_END_PADDING = 10800;

async function getDevice() {
  const device = await discoverDevice();
  if (!device?.DeviceAuth) throw new Error('DeviceAuth not present in discover.json');
  return device;
}

/** True when the device has DVR storage attached (i.e. can record on its own). */
export async function isDeviceDvrAvailable() {
  try {
    const device = await discoverDevice();
    return !!(device?.StorageURL && device?.DeviceAuth);
  } catch {
    return false;
  }
}

async function apiGet(endpoint, params) {
  const { DeviceAuth } = await getDevice();
  const qs = new URLSearchParams({ DeviceAuth, ...params });
  const res = await fetch(`${API}/${endpoint}?${qs}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`SiliconDust ${endpoint} failed: ${res.status}`);
  return res.json();
}

/** POST to recording_rules. Returns the full list of rules after the change. */
async function rulesCommand(params) {
  const { DeviceAuth } = await getDevice();
  const body = new URLSearchParams({ DeviceAuth });
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') body.set(k, String(v));
  }
  const res = await fetch(`${API}/recording_rules`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`SiliconDust recording_rules ${params.Cmd} failed: ${res.status} ${text.slice(0, 200)}`);
  let json;
  try { json = JSON.parse(text); } catch {
    throw new Error(`SiliconDust recording_rules ${params.Cmd} returned non-JSON: ${text.slice(0, 200)}`);
  }
  return Array.isArray(json) ? json : [];
}

/**
 * Tell the device's record engine to re-fetch rules and recompute its schedule.
 * Must be called after every rule add/change/delete.
 */
export async function syncRecordEngine() {
  const device = await getDevice();
  if (!device.StorageURL) throw new Error('No storage attached to device');
  // StorageURL is the full recorded_files.json URL; the sync endpoint lives at its origin.
  const origin = new URL(device.StorageURL).origin;
  const res = await fetch(`${origin}/recording_events.post?sync`, {
    method: 'POST',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Record engine sync failed: ${res.status}`);
}

export async function listRules() {
  const rules = await apiGet('recording_rules', {});
  return Array.isArray(rules) ? rules : [];
}

/** Upcoming airings the device will record (max 100). */
export async function listUpcoming() {
  const items = await apiGet('upcoming_recordings', {});
  return Array.isArray(items) ? items : [];
}

function normalizeTitle(t) {
  return String(t || '')
    .toLowerCase()
    .replace(/[‘’']/g, '')
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Resolve a SiliconDust SeriesID from a title (and optional channel).
 * Requires exactly one exact (normalized) title match; otherwise throws so we
 * never attach a rule to the wrong show.
 */
export async function resolveSeriesId(title, channelGuideNumber = null) {
  const search = channelGuideNumber ? `${channelGuideNumber} ${title}` : title;
  const results = (await apiGet('search', { Search: search })) || [];
  const want = normalizeTitle(title);
  const matches = results.filter((r) => normalizeTitle(r.Title) === want);
  const unique = [...new Map(matches.map((m) => [m.SeriesID, m])).values()];
  if (unique.length === 1) return unique[0].SeriesID;
  if (unique.length === 0) {
    throw new Error(`No SiliconDust series found matching "${title}"${channelGuideNumber ? ` on ${channelGuideNumber}` : ''}`);
  }
  throw new Error(`Multiple SiliconDust series match "${title}": ${unique.map((u) => u.SeriesID).join(', ')}`);
}

/**
 * Find a specific airing in SiliconDust's guide (channel + start time ± 5 min).
 * A one-time rule only fires if its DateTimeOnly equals SiliconDust's own start
 * time, so we must use their timestamp, not the local EPG's. Throws if no
 * matching airing is found rather than creating a rule that would never fire.
 * Returns { seriesId, startTime, endTime, title, episodeNumber }.
 */
export async function resolveAiring(channelGuideNumber, startTime, title) {
  const TOLERANCE = 300;
  const guide = await apiGet('guide', {
    Channel: channelGuideNumber,
    Start: String(startTime - 2 * TOLERANCE),
    Duration: '1',
  });
  const channel = (guide || []).find((c) => c.GuideNumber === channelGuideNumber);
  const near = (channel?.Guide || [])
    .filter((p) => p.SeriesID && Math.abs(p.StartTime - startTime) <= TOLERANCE);
  const want = normalizeTitle(title);
  const prog = near.find((p) => normalizeTitle(p.Title) === want)
    // Titles can differ slightly between guide sources; accept an exact-time match
    || near.find((p) => p.StartTime === startTime);
  if (!prog) {
    throw new Error(`No SiliconDust guide airing for "${title}" on ${channelGuideNumber} at ${new Date(startTime * 1000).toISOString()}`);
  }
  return {
    seriesId: prog.SeriesID,
    startTime: prog.StartTime,
    endTime: prog.EndTime,
    title: prog.Title,
    episodeNumber: prog.EpisodeNumber || null,
  };
}

function padding(minutes, max) {
  // 0/undefined → let SiliconDust apply its 30s default
  if (!minutes) return undefined;
  return Math.min(Math.max(0, Math.round(minutes * 60)), max);
}

/**
 * Create or update a series rule. SiliconDust treats "add" on an existing series
 * as an update. Returns the RecordingRuleID.
 */
export async function upsertSeriesRule({ seriesId, channelGuideNumber, paddingBefore, paddingAfter }) {
  const rules = await rulesCommand({
    Cmd: 'add',
    SeriesID: seriesId,
    ChannelOnly: channelGuideNumber || undefined,
    StartPadding: padding(paddingBefore, MAX_START_PADDING),
    EndPadding: padding(paddingAfter, MAX_END_PADDING),
  });
  const rule = rules.find((r) => r.SeriesID === seriesId && !r.DateTimeOnly);
  if (!rule) throw new Error(`SiliconDust did not return a series rule for ${seriesId}`);
  return String(rule.RecordingRuleID);
}

/** Create a rule for a single airing. Returns the RecordingRuleID. */
export async function addOneTimeRule({ seriesId, channelGuideNumber, startTime, paddingBefore, paddingAfter }) {
  const rules = await rulesCommand({
    Cmd: 'add',
    SeriesID: seriesId,
    DateTimeOnly: startTime,
    ChannelOnly: channelGuideNumber,
    StartPadding: padding(paddingBefore, MAX_START_PADDING),
    EndPadding: padding(paddingAfter, MAX_END_PADDING),
  });
  const rule = rules.find(
    (r) => r.SeriesID === seriesId && Number(r.DateTimeOnly) === Number(startTime)
  );
  if (!rule) throw new Error(`SiliconDust did not return a one-time rule for ${seriesId} @ ${startTime}`);
  return String(rule.RecordingRuleID);
}

export async function deleteRule(recordingRuleId) {
  await rulesCommand({ Cmd: 'delete', RecordingRuleID: recordingRuleId });
}

/** Delete a finished recording from the device's storage (does not re-record). */
export async function deleteDeviceRecording(deviceRecordingId) {
  const device = await getDevice();
  if (!device.StorageURL) throw new Error('No storage attached to device');
  const origin = new URL(device.StorageURL).origin;
  const url = `${origin}/recorded/cmd?id=${encodeURIComponent(deviceRecordingId)}&cmd=delete&rerecord=0`;
  const res = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Device delete failed: ${res.status}`);
}
