import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';

import channelsRouter from './routes/channels.js';
import streamRouter from './routes/stream.js';
import guideRouter from './routes/guide.js';
import recordingsRouter from './routes/recordings.js';
import settingsRouter from './routes/settings.js';
import artworkRouter from './routes/artwork.js';
import { startScheduler } from './recordings/scheduler.js';
import { getDb } from './db.js';
import { detectEncoder } from './transcoder.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3001;
const RECORDINGS_DIR = path.resolve(process.env.RECORDINGS_DIR || './recordings');
const IS_PROD = process.env.NODE_ENV === 'production';

// Ensure recordings directory exists
fs.mkdirSync(RECORDINGS_DIR, { recursive: true });

// Initialize DB
getDb();

const app = express();

app.use(cors());
app.use(express.json());

// API routes
app.use('/api/channels', channelsRouter);
app.use('/api/stream', streamRouter);
app.use('/api/guide', guideRouter);
app.use('/api/recordings', recordingsRouter);
app.use('/api/settings', settingsRouter);
app.use('/api/artwork', artworkRouter);

// Serve saved recordings as static files
app.use('/recordings', express.static(RECORDINGS_DIR));

// In production, serve the built client
if (IS_PROD) {
  const publicDir = path.join(__dirname, 'public');
  app.use(express.static(publicDir));
  app.get('*', (req, res) => {
    res.sendFile(path.join(publicDir, 'index.html'));
  });
}

// JSON error handler for API routes (async rejections arrive here via asyncRouter)
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(`[HTTP] ${req.method} ${req.originalUrl} failed:`, err.message);
  if (res.headersSent) return res.end();
  res.status(err.status || 500).json({ error: err.message || 'Internal error' });
});

// Backstop: log stray rejections from background work instead of letting Node
// exit and take the scheduler (and any in-progress recordings) down with it.
process.on('unhandledRejection', (reason) => {
  console.error('[Process] Unhandled rejection:', reason instanceof Error ? reason.stack : reason);
});

app.listen(PORT, () => {
  console.log(`HomeDVR server running on http://localhost:${PORT}`);
  if (!IS_PROD) console.log(`Open the app at http://localhost:5173`);
  detectEncoder(); // warm up HW encoder detection before first stream request
});

// Start the recording scheduler
startScheduler();

export { RECORDINGS_DIR };
