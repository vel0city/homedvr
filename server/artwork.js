/**
 * TV show artwork lookup via TVMaze (free, no API key required).
 * Results are cached in the DB for 30 days to stay well within rate limits.
 */
import { getDb } from './db.js';

const TVMAZE_SEARCH = 'https://api.tvmaze.com/singlesearch/shows';
const CACHE_TTL_SECS = 30 * 24 * 60 * 60; // 30 days

export async function getArtwork(title) {
  if (!title) return null;

  const db = getDb();
  const now = Math.floor(Date.now() / 1000);

  const cached = db.prepare('SELECT url, fetched_at FROM artwork_cache WHERE title = ?').get(title);
  if (cached && now - cached.fetched_at < CACHE_TTL_SECS) {
    return cached.url ?? null;
  }

  let url = null;
  try {
    const res = await fetch(`${TVMAZE_SEARCH}?q=${encodeURIComponent(title)}`, {
      signal: AbortSignal.timeout(6000),
      headers: { 'User-Agent': 'HomeDVR/0.1' },
    });
    if (res.ok) {
      const data = await res.json();
      url = data?.image?.medium ?? data?.image?.original ?? null;
    }
  } catch (e) {
    console.warn(`[Artwork] TVMaze lookup failed for "${title}":`, e.message);
    // Don't cache on network error — retry next request
    return null;
  }

  db.prepare(`
    INSERT OR REPLACE INTO artwork_cache (title, url, fetched_at)
    VALUES (?, ?, ?)
  `).run(title, url, now);

  return url;
}
