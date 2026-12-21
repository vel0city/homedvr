import path from 'path';

// Leaf module (no app imports) so it's safe to import from anywhere, including
// modules in an import cycle (e.g. recordings/ffmpeg.js <-> recordings/transcode-queue.js).
export const RECORDINGS_DIR = path.resolve(process.env.RECORDINGS_DIR || './recordings');
