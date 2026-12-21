import { asyncRouter } from './async-router.js';
import path from 'path';
import fs from 'fs';
import { getStreamUrl } from '../hdhomerun.js';
import {
  ensureHlsSession, touchSession, hlsDirFor,
  QUALITY_PRESETS, DEFAULT_QUALITY, encoderInfo, activeSessions,
} from '../transcoder.js';

const router = asyncRouter();

function parseQuality(q) {
  return (q && q in QUALITY_PRESETS) ? q : DEFAULT_QUALITY;
}

/**
 * GET /api/stream/encoder
 * Returns the detected hardware encoder and available quality presets.
 */
router.get('/encoder', (req, res) => {
  res.json(encoderInfo());
});

/**
 * GET /api/stream/sessions
 * Lists active transcoder sessions.
 */
router.get('/sessions', (req, res) => {
  res.json({ sessions: activeSessions() });
});

/**
 * GET /api/stream/hls/:guideNumber/:quality/index.m3u8
 * Starts (or reuses) a transcoding session and returns the HLS playlist.
 * :quality is one of: high | medium | low  (defaults to 'high' if unrecognised)
 * First request takes ~4-6s while FFmpeg generates the first segment.
 */
router.get('/hls/:guideNumber/:quality/index.m3u8', async (req, res) => {
  const { guideNumber } = req.params;
  const quality = parseQuality(req.params.quality);
  try {
    const streamUrl = getStreamUrl(guideNumber);
    const dir = await ensureHlsSession(guideNumber, streamUrl, quality);
    const playlistPath = path.join(dir, 'index.m3u8');
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    res.setHeader('Cache-Control', 'no-cache, no-store');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.sendFile(playlistPath);
  } catch (e) {
    console.error(`[Stream/HLS] ${guideNumber}/${quality}:`, e.message);
    res.status(500).json({ error: e.message });
  }
});

/**
 * GET /api/stream/hls/:guideNumber/:quality/:segment
 * Serves a transcoded HLS segment (.ts file) and refreshes the idle timer.
 */
router.get('/hls/:guideNumber/:quality/:segment', (req, res) => {
  const { guideNumber, segment } = req.params;
  const quality = parseQuality(req.params.quality);

  if (!/^[\w%-]+\.ts$/.test(segment)) return res.status(400).end();

  touchSession(guideNumber, quality);

  const segPath = path.join(hlsDirFor(guideNumber, quality), segment);
  if (!fs.existsSync(segPath)) return res.status(404).end();

  res.setHeader('Content-Type', 'video/mp2t');
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(segPath);
});

/**
 * GET /api/stream/:guideNumber
 * Raw MPEG-TS proxy — kept for tooling/recording use, not browser playback.
 */
router.get('/:guideNumber', async (req, res) => {
  const { guideNumber } = req.params;

  try {
    const streamUrl = getStreamUrl(guideNumber);

    res.setHeader('Content-Type', 'video/mp2t');
    res.setHeader('Transfer-Encoding', 'chunked');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Accel-Buffering', 'no');

    const controller = new AbortController();
    req.on('close', () => controller.abort());

    const upstream = await fetch(streamUrl, { signal: controller.signal });
    if (!upstream.ok) {
      return res.status(502).json({ error: `Device stream error: ${upstream.status}` });
    }

    const reader = upstream.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(value);
      }
    } catch (e) {
      if (e.name !== 'AbortError') console.error(`[Stream] ${guideNumber}:`, e.message);
    } finally {
      res.end();
    }
  } catch (e) {
    if (e.name === 'AbortError') return;
    if (!res.headersSent) res.status(500).json({ error: e.message });
  }
});

export default router;
