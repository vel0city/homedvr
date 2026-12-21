/**
 * HD Homerun device-side recording API.
 *
 * The FLEX 4K can record directly to attached USB storage when present.
 * discoverDevice() will include a StorageURL field if storage is available.
 *
 * API surface (SiliconDust StorageServer):
 *   StorageURL from discover.json IS the full recorded_files.json URL
 *   e.g. "http://192.168.90.15/recorded_files.json"
 *   GET  <StorageURL>                                  - list recordings
 *
 * Scheduling, cancelling and deleting go through the HDHomeRun DVR cloud API;
 * see hdhr-dvr.js.
 */
import { getDeviceStorage, discoverDevice } from '../hdhomerun.js';

export async function getStorageUrl() {
  return getDeviceStorage();
}

export async function isDeviceStorageAvailable() {
  const url = await getStorageUrl();
  return !!url;
}

/**
 * List all individual recording episodes stored on the device.
 *
 * The device exposes a two-level structure:
 *   GET /recorded_files.json              → array of series groups (no PlayURL)
 *   GET /recorded_files.json?SeriesID=X   → array of individual episodes (has PlayURL)
 *
 * This function fetches both levels and returns a flat array of episodes.
 *
 * It throws on ANY failure (device unreachable, no storage, non-200, bad JSON,
 * a failed episode fetch) rather than returning a partial/empty list. Callers like
 * device-sync treat the returned list as authoritative and mark anything missing
 * as deleted, so a false "empty" result would wipe the library. This happened when
 * the device's IP filtering returned 404s to a VPN client.
 */
export class NoDeviceStorageError extends Error {}

export async function listDeviceRecordings() {
  // Use discoverDevice directly (not getStorageUrl) so network errors propagate
  // instead of being indistinguishable from "no storage attached".
  const device = await discoverDevice();
  const storageUrl = device.StorageURL;
  if (!storageUrl) throw new NoDeviceStorageError('No storage attached to device');

  const res = await fetch(storageUrl, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Device recording list failed: ${res.status}`);

  const groups = await res.json();
  if (!Array.isArray(groups)) throw new Error('Device recording list was not an array');

  // Fetch individual episodes for every series group in parallel
  const results = await Promise.all(
    groups.map(async (group) => {
      if (!group.EpisodesURL) {
        throw new Error(`Series group "${group.Title}" has no EpisodesURL`);
      }
      const r = await fetch(group.EpisodesURL, { signal: AbortSignal.timeout(10_000) });
      if (!r.ok) throw new Error(`Episode list for "${group.Title}" failed: ${r.status}`);
      const episodes = await r.json();
      if (!Array.isArray(episodes)) {
        throw new Error(`Episode list for "${group.Title}" was not an array`);
      }
      // Carry the group's ImageURL down to each episode (some episodes omit it)
      return episodes.map((ep) => ({
        ...ep,
        ImageURL: ep.ImageURL || group.ImageURL || null,
      }));
    })
  );

  return results.flat();
}
