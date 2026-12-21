import { asyncRouter } from './async-router.js';
import { getProgramsInWindow, triggerRefresh } from '../epg/index.js';
import { getDb } from '../db.js';

const router = asyncRouter();

/**
 * GET /api/guide?start=<unix>&end=<unix>&channels=4.1,5.1
 * Returns EPG programs for the given time window.
 * Defaults to now -> now+4h.
 */
router.get('/', (req, res) => {
  const now = Math.floor(Date.now() / 1000);
  const start = parseInt(req.query.start, 10) || now;
  const end = parseInt(req.query.end, 10) || now + 4 * 3600;
  const channels = req.query.channels ? req.query.channels.split(',') : null;

  const programs = getProgramsInWindow(start, end, channels);

  // Group by channel
  const byChannel = {};
  for (const p of programs) {
    if (!byChannel[p.channel_guide_number]) byChannel[p.channel_guide_number] = [];
    byChannel[p.channel_guide_number].push(p);
  }

  res.json({ start, end, channels: byChannel });
});

// GET /api/guide/program/:id
router.get('/program/:id', (req, res) => {
  const prog = getDb().prepare('SELECT * FROM programs WHERE id = ?').get(req.params.id);
  if (!prog) return res.status(404).json({ error: 'Program not found' });
  res.json(prog);
});

// POST /api/guide/refresh  — force EPG reload
router.post('/refresh', async (req, res) => {
  try {
    const result = await triggerRefresh();
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

export default router;
