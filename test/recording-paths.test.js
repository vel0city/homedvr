import './setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { sanitizeFilename, buildRecordingPath } from '../server/recordings/ffmpeg.js';
import { getDb } from '../server/db.js';

const DIR = process.env.RECORDINGS_DIR;
const inDir = (p) => path.relative(DIR, p) && !path.relative(DIR, p).startsWith('..');

test('sanitizeFilename strips unsafe characters and collapses whitespace', () => {
  assert.equal(sanitizeFilename('Law & Order: SVU'), 'Law Order SVU');
  assert.equal(sanitizeFilename('  Jeopardy!   Tonight  '), 'Jeopardy Tonight');
  assert.equal(sanitizeFilename('a/b\\c'), 'abc');
  assert.equal(sanitizeFilename('x'.repeat(200)).length, 80);
});

test('sanitizeFilename never returns ".", "..", a hidden name or an empty string', () => {
  for (const bad of ['.', '..', '...', ' .. ', '', '   ', '!!!', null, undefined]) {
    const out = sanitizeFilename(bad);
    assert.ok(out.length > 0, `empty result for ${JSON.stringify(bad)}`);
    assert.ok(!out.startsWith('.'), `"${out}" starts with a dot`);
  }
  assert.equal(sanitizeFilename('..'), 'Untitled');
  assert.equal(sanitizeFilename('.hack//Sign'), 'hackSign');
  assert.equal(sanitizeFilename('Mr. Robot'), 'Mr. Robot');
});

test('episodic recordings go in a per-series folder as "Title SxxEyy"', () => {
  const p = buildRecordingPath({ id: 1, title: 'Wild Kratts', season: 6, episode: 3, start_time: 0 });
  assert.equal(p, path.join(DIR, 'Wild Kratts', 'Wild Kratts S06E03.ts'));
  assert.ok(fs.statSync(path.dirname(p)).isDirectory());
});

test('non-episodic recordings include the local start time', () => {
  const start = Math.floor(new Date(2026, 0, 2, 18, 30).getTime() / 1000); // local time
  const p = buildRecordingPath({ id: 2, title: 'Evening News', start_time: start }, '.mkv');
  assert.equal(p, path.join(DIR, 'Evening News 2026-01-02 1830.mkv'));
});

test('a title of ".." cannot escape the recordings folder', () => {
  const episodic = buildRecordingPath({ id: 3, title: '..', season: 1, episode: 1, start_time: 0 });
  const oneOff = buildRecordingPath({ id: 4, title: '../../etc', start_time: 0 });
  assert.ok(inDir(episodic), episodic);
  assert.ok(inDir(oneOff), oneOff);
});

test('paths already used on disk or by another recording get a numeric suffix', () => {
  const rec = { id: 10, title: 'Nova', season: 50, episode: 1, start_time: 0 };
  const first = buildRecordingPath(rec);
  fs.writeFileSync(first, '');
  const second = buildRecordingPath(rec);
  assert.equal(second, path.join(DIR, 'Nova', 'Nova S50E01 (2).ts'));

  getDb().prepare(`INSERT INTO recordings (id, title, start_time, end_time, status, filepath)
                   VALUES (11, 'Nova', 0, 1, 'completed', ?)`).run(second);
  assert.equal(buildRecordingPath(rec), path.join(DIR, 'Nova', 'Nova S50E01 (3).ts'));
  // ...but a recording's own path is not a conflict with itself
  assert.equal(buildRecordingPath({ ...rec, id: 11 }), second);
});
