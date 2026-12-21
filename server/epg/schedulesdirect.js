/**
 * Schedules Direct EPG client.
 * https://schedulesdirect.org / https://github.com/SchedulesDirect/JSON-Service/wiki/API-20141201
 *
 * Requires SD_USERNAME and SD_PASSWORD_SHA1 in .env
 * and SD_LINEUP (e.g. "USA-OTA-75201" for DFW ZIP 75201).
 */
import { getDb, transaction } from '../db.js';

const SD_API = 'https://json.schedulesdirect.org/20141201';

let tokenCache = null;
let tokenExpiry = 0;

async function getToken() {
  if (tokenCache && Date.now() < tokenExpiry) return tokenCache;

  const username = process.env.SD_USERNAME;
  const passwordSha1 = process.env.SD_PASSWORD_SHA1;
  if (!username || !passwordSha1) throw new Error('SD_USERNAME / SD_PASSWORD_SHA1 not configured');

  const res = await fetch(`${SD_API}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: passwordSha1 }),
  });
  const data = await res.json();
  if (data.code !== 0) throw new Error(`SD auth failed: ${data.message}`);

  tokenCache = data.token;
  tokenExpiry = Date.now() + 23 * 3600_000; // tokens last ~24h
  return tokenCache;
}

async function sdFetch(path, options = {}) {
  const token = await getToken();
  const res = await fetch(`${SD_API}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      token,
      ...(options.headers || {}),
    },
  });
  if (!res.ok) throw new Error(`SD API error ${res.status} on ${path}`);
  return res.json();
}

export async function fetchSchedulesDirect() {
  const lineup = process.env.SD_LINEUP;
  if (!lineup) throw new Error('SD_LINEUP not configured');

  const db = getDb();
  const dbChannels = db.prepare('SELECT guide_number, guide_name FROM channels').all();

  // Ensure lineup is added to account
  await ensureLineup(lineup);

  // Get station -> channel mapping
  const lineupData = await sdFetch(`/lineups/${lineup}`);
  const stationMap = buildStationMap(lineupData.map || [], dbChannels);

  if (Object.keys(stationMap).length === 0) {
    // Throw (don't return success) so refresh() falls back to the next guide source
    throw new Error(`No stations in lineup ${lineup} match this device's channels`);
  }

  const stationIds = Object.keys(stationMap);

  // Fetch schedules for today + next 2 days
  const dates = [0, 1, 2].map((offset) => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    return d.toISOString().slice(0, 10);
  });

  const scheduleRes = await sdFetch('/schedules', {
    method: 'POST',
    body: JSON.stringify(stationIds.map((id) => ({ stationID: id, date: dates }))),
  });

  // Collect all program IDs
  const programIdSet = new Set();
  for (const station of scheduleRes) {
    for (const prog of station.programs || []) {
      programIdSet.add(prog.programID);
    }
  }

  // Fetch program details in batches of 500
  const programIds = [...programIdSet];
  const details = {};
  for (let i = 0; i < programIds.length; i += 500) {
    const batch = await sdFetch('/programs', {
      method: 'POST',
      body: JSON.stringify(programIds.slice(i, i + 500)),
    });
    for (const p of batch) details[p.programID] = p;
  }

  // Insert programs into DB
  const insert = db.prepare(`
    INSERT OR REPLACE INTO programs
      (channel_guide_number, title, subtitle, description,
       start_time, end_time, category, season, episode,
       original_air_date, is_new, program_id)
    VALUES
      (@channel_guide_number, @title, @subtitle, @description,
       @start_time, @end_time, @category, @season, @episode,
       @original_air_date, @is_new, @program_id)
  `);

  let count = 0;
  const insertAll = () => transaction(() => {
    for (const station of scheduleRes) {
      const guideNumber = stationMap[station.stationID];
      if (!guideNumber) continue;
      for (const slot of station.programs || []) {
        const detail = details[slot.programID] || {};
        const startTime = Math.floor(new Date(slot.airDateTime).getTime() / 1000);
        const endTime = startTime + (slot.duration || 1800);

        const title =
          detail.titles?.[0]?.title120 ||
          detail.episodeTitle150 ||
          slot.programID;

        insert.run({
          channel_guide_number: guideNumber,
          title,
          subtitle: detail.episodeTitle150 || null,
          description: detail.descriptions?.description1000?.[0]?.description || null,
          start_time: startTime,
          end_time: endTime,
          category: detail.genres?.[0] || null,
          season: detail.metadata?.Gracenote?.season || null,
          episode: detail.metadata?.Gracenote?.episode || null,
          original_air_date: detail.originalAirDate || null,
          is_new: slot.new ? 1 : 0,
          program_id: slot.programID,
        });
        count++;
      }
    }
  });
  insertAll(); // calls transaction()

  console.log(`[SD] Imported ${count} programs`);
  return { programs: count };
}

async function ensureLineup(lineup) {
  try {
    const res = await sdFetch('/status');
    const hasLineup = res.lineups?.some((l) => l.lineup === lineup);
    if (!hasLineup) {
      await sdFetch(`/lineups/${lineup}`, { method: 'PUT' });
      console.log(`[SD] Added lineup ${lineup}`);
    }
  } catch (e) {
    console.warn('[SD] Could not verify lineup:', e.message);
  }
}

/**
 * Derive the device guide number ("4.1") for a lineup map entry. Per the SD
 * API-20141201 docs, map entry shape depends on lineup type:
 *   Antenna:          { stationID, uhfVhf, atscMajor, atscMinor }
 *   QAM:              { stationID, channel, virtualChannel, channelMajor, channelMinor, ... }
 *   Cable/Satellite:  { stationID, channel }   (channel is a string, e.g. "001")
 */
export function guideNumberForMapEntry(entry) {
  if (entry.atscMajor != null && entry.atscMinor != null) return `${entry.atscMajor}.${entry.atscMinor}`;
  if (entry.channelMajor != null && entry.channelMinor != null) return `${entry.channelMajor}.${entry.channelMinor}`;
  if (entry.virtualChannel) return String(entry.virtualChannel);
  if (entry.channel) return String(entry.channel);
  return null; // e.g. analog-only antenna station (uhfVhf only)
}

function buildStationMap(mapEntries, dbChannels) {
  const result = {};
  for (const entry of mapEntries) {
    const guideNumber = guideNumberForMapEntry(entry);
    if (!guideNumber) continue;
    const dbCh = dbChannels.find((c) => c.guide_number === guideNumber);
    if (dbCh) result[entry.stationID] = guideNumber;
  }
  return result;
}
