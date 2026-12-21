/**
 * SiliconDust free XMLTV guide API.
 *
 * Authenticates via the DeviceAuth token already embedded in the device's
 * discover.json — no user account or subscription required. Free tier gives
 * 2 days of guide data in standard XMLTV format.
 *
 * SiliconDust asks clients to randomise their refresh interval between 20–28
 * hours and never fetch at exactly midnight.
 *
 * API: https://api.hdhomerun.com/api/xmltv?DeviceAuth=<urlencoded-token>
 * Returns gzip-compressed XMLTV (Node fetch decompresses automatically).
 */
import { discoverDevice } from '../hdhomerun.js';

const GUIDE_URL = 'https://api.hdhomerun.com/api/xmltv';

// Randomise refresh interval between 20–28 hours as requested by SiliconDust
export const HDHR_GUIDE_INTERVAL_MS =
  (20 + Math.random() * 8) * 60 * 60 * 1000;

export async function fetchHdhrGuide() {
  const device = await discoverDevice();
  const deviceAuth = device?.DeviceAuth;
  if (!deviceAuth) throw new Error('DeviceAuth not present in discover.json');

  const url = `${GUIDE_URL}?DeviceAuth=${encodeURIComponent(deviceAuth)}`;
  console.log('[EPG/HDHR] Fetching guide from api.hdhomerun.com…');

  const res = await fetch(url, {
    headers: {
      'Accept-Encoding': 'gzip',
      'User-Agent': 'HomeDVR/0.1',
    },
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`HDHR guide API returned ${res.status} ${res.statusText}. Body: ${body.slice(0, 300)}`);
  }

  const contentType = res.headers.get('content-type') || '';
  console.log(`[EPG/HDHR] Response: ${res.status}, content-type: ${contentType}`);

  // Node's built-in fetch (undici) decompresses gzip automatically
  const xml = await res.text();
  console.log(`[EPG/HDHR] Response preview: ${xml.slice(0, 120).replace(/\s+/g, ' ')}`);
  return xml;
}
