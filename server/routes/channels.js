import { asyncRouter } from './async-router.js';
import { syncChannels, getChannels, getChannel } from '../hdhomerun.js';
import { getCurrentProgram } from '../epg/index.js';
import { getDb } from '../db.js';

const router = asyncRouter();

// GET /api/channels
router.get('/', async (req, res) => {
  try {
    const channels = getChannels();
    if (channels.length === 0) {
      // Auto-sync on first request
      const synced = await syncChannels();
      return res.json(synced);
    }
    res.json(channels);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/channels/sync  — force refresh from device
router.post('/sync', async (req, res) => {
  try {
    const channels = await syncChannels();
    res.json({ ok: true, count: channels.length, channels });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// GET /api/channels/:guideNumber
router.get('/:guideNumber', (req, res) => {
  const ch = getChannel(req.params.guideNumber);
  if (!ch) return res.status(404).json({ error: 'Channel not found' });
  const now = Math.floor(Date.now() / 1000);
  const current = getCurrentProgram(req.params.guideNumber);
  res.json({ ...ch, current_program: current || null });
});

// PATCH /api/channels/:guideNumber  — toggle favorite/hidden
router.patch('/:guideNumber', (req, res) => {
  const { favorite, hidden } = req.body;
  const db = getDb();
  const ch = db.prepare('SELECT id FROM channels WHERE guide_number = ?').get(req.params.guideNumber);
  if (!ch) return res.status(404).json({ error: 'Channel not found' });

  if (favorite !== undefined) {
    db.prepare('UPDATE channels SET favorite = ? WHERE guide_number = ?').run(favorite ? 1 : 0, req.params.guideNumber);
  }
  if (hidden !== undefined) {
    db.prepare('UPDATE channels SET hidden = ? WHERE guide_number = ?').run(hidden ? 1 : 0, req.params.guideNumber);
  }
  res.json({ ok: true });
});

export default router;
