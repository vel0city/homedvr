import './setup.js';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { applySeriesRules } from '../server/recordings/manager.js';
import { getDb } from '../server/db.js';

// Local (FFmpeg) scheduling path: no HDHomeRun DVR storage, so nothing here
// touches the network.
const db = getDb();
const HOUR = 3600;
const base = Math.floor(Date.now() / 1000) + 24 * HOUR;

function addProgram(ch, title, start, extra = {}) {
  db.prepare(`INSERT INTO programs (channel_guide_number, title, start_time, end_time, season, episode)
              VALUES (?, ?, ?, ?, ?, ?)`)
    .run(ch, title, start, start + HOUR / 2, extra.season ?? null, extra.episode ?? null);
}

function addRule(fields) {
  const r = { channel_guide_number: null, padding_before: 0, padding_after: 0, skip_duplicates: 0, ...fields };
  return db.prepare(`INSERT INTO series_rules
      (title, channel_guide_number, padding_before, padding_after, skip_duplicates, record_new_only)
      VALUES (?, ?, ?, ?, ?, 0)`)
    .run(r.title, r.channel_guide_number, r.padding_before, r.padding_after, r.skip_duplicates)
    .lastInsertRowid;
}

const scheduled = () => db.prepare(
  `SELECT title, channel_guide_number, start_time, end_time, season, episode, series_rule_id
   FROM recordings WHERE status = 'scheduled' ORDER BY start_time`).all();

beforeEach(() => {
  db.exec('DELETE FROM recordings; DELETE FROM series_rules; DELETE FROM programs; DELETE FROM channels;');
  const ins = db.prepare('INSERT INTO channels (guide_number, guide_name, stream_url) VALUES (?, ?, ?)');
  ins.run('4.1', 'KDFW', 'http://hdhr/auto/v4.1');
  ins.run('13.1', 'KERA', 'http://hdhr/auto/v13.1');
});

test('schedules every upcoming airing whose title matches (case-insensitive)', async () => {
  addRule({ title: 'wild kratts' });
  addProgram('13.1', 'Wild Kratts', base);
  addProgram('4.1', 'Wild Kratts', base + HOUR);
  addProgram('13.1', 'Nova', base + 2 * HOUR);
  addProgram('13.1', 'Wild Kratts', base - 48 * HOUR); // already aired

  assert.equal(await applySeriesRules(), 2);
  assert.deepEqual(scheduled().map((r) => r.channel_guide_number), ['13.1', '4.1']);
});

test('honors a channel restriction and applies padding in minutes', async () => {
  const id = addRule({ title: 'Nova', channel_guide_number: '13.1', padding_before: 2, padding_after: 5 });
  addProgram('13.1', 'Nova', base);
  addProgram('4.1', 'Nova', base);

  await applySeriesRules();
  const rows = scheduled();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].channel_guide_number, '13.1');
  assert.equal(rows[0].series_rule_id, id);
  assert.equal(rows[0].start_time, base - 2 * 60);
  assert.equal(rows[0].end_time, base + HOUR / 2 + 5 * 60);
});

test('is idempotent: re-running does not create duplicates', async () => {
  addRule({ title: 'Nova', padding_before: 1 });
  addProgram('13.1', 'Nova', base);
  await applySeriesRules();
  assert.equal(await applySeriesRules(), 0);
  assert.equal(scheduled().length, 1);
});

test('a cancelled airing stays cancelled', async () => {
  addRule({ title: 'Nova' });
  addProgram('13.1', 'Nova', base);
  await applySeriesRules();
  db.prepare(`UPDATE recordings SET status = 'cancelled'`).run();
  assert.equal(await applySeriesRules(), 0);
  assert.equal(scheduled().length, 0);
});

test('skip_duplicates skips episodes already recorded or scheduled for the rule', async () => {
  const id = addRule({ title: 'Wild Kratts', skip_duplicates: 1 });
  db.prepare(`INSERT INTO recordings (title, start_time, end_time, status, series_rule_id, season, episode)
              VALUES ('Wild Kratts', 1, 2, 'completed', ?, 6, 13)`).run(id);
  addProgram('13.1', 'Wild Kratts', base, { season: 6, episode: 13 });       // already have it
  addProgram('13.1', 'Wild Kratts', base + HOUR, { season: 6, episode: 14 }); // new episode
  addProgram('4.1', 'Wild Kratts', base + 2 * HOUR, { season: 6, episode: 14 }); // same new ep, again

  assert.equal(await applySeriesRules(), 1);
  assert.deepEqual(scheduled().map((r) => [r.season, r.episode]), [[6, 14]]);
});
