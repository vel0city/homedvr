/**
 * Import this first in every test file. It points the app at an in-memory
 * database and a throwaway recordings folder before any app module loads
 * (ES modules evaluate in import order). `node --test` runs each test file in
 * its own process, so every file gets a fresh DB.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

process.env.HOMEDVR_DB = ':memory:';
process.env.RECORDINGS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'homedvr-test-'));
delete process.env.HDHR_DVR_SERIES_RULES;

process.on('exit', () => {
  fs.rmSync(process.env.RECORDINGS_DIR, { recursive: true, force: true });
});
