import './setup.js';
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { importXmltvString } from '../server/epg/xmltv.js';
import { getDb } from '../server/db.js';

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<tv>
  <channel id="I4.1.schedulesdirect.json"><display-name>KDFW</display-name></channel>
  <channel id="whatever-5"><display-name>5.1 KXAS</display-name></channel>
  <channel id="by-name"><display-name>KERA</display-name></channel>
  <channel id="unknown"><display-name>99.9 NOPE</display-name></channel>

  <programme start="20260105180000 -0600" stop="20260105183000 -0600" channel="I4.1.schedulesdirect.json">
    <title lang="en">Wild Kratts</title>
    <sub-title lang="en">Bat Sitters</sub-title>
    <desc lang="en">The brothers look after bats.</desc>
    <category lang="en">Children</category>
    <category lang="en">Animated</category>
    <episode-num system="xmltv_ns">5.12.</episode-num>
    <episode-num system="dd_progid">EP01234567.0042</episode-num>
    <new />
  </programme>
  <programme start="20260106000000 +0000" stop="20260106010000 +0000" channel="whatever-5">
    <title>1.1</title>
  </programme>
  <programme start="20260105190000 -0600" stop="20260105200000 -0600" channel="by-name">
    <title>Nova</title>
  </programme>
  <programme start="20260105200000 -0600" stop="20260105210000 -0600" channel="by-name">
    <title>Law &amp; Order</title>
    <desc>Caf&#233; &lt;scene&gt; &#x2014; &quot;quoted&quot;</desc>
  </programme>
  <programme start="20260105190000 -0600" stop="20260105200000 -0600" channel="unknown">
    <title>Unmapped channel</title>
  </programme>
  <programme start="bad" stop="20260105200000 -0600" channel="by-name">
    <title>Bad time</title>
  </programme>
</tv>`;

let rows;
before(async () => {
  const db = getDb();
  const ins = db.prepare('INSERT INTO channels (guide_number, guide_name, stream_url) VALUES (?, ?, ?)');
  ins.run('4.1', 'KDFW', 'http://hdhr/auto/v4.1');
  ins.run('5.1', 'KXAS', 'http://hdhr/auto/v5.1');
  ins.run('13.1', 'KERA', 'http://hdhr/auto/v13.1');
  const result = await importXmltvString(XML);
  assert.deepEqual(result, { channels: 3, programs: 4 });
  rows = db.prepare('SELECT * FROM programs ORDER BY start_time').all();
});

test('maps XMLTV channels by id, display-name number, or call sign', () => {
  assert.deepEqual([...new Set(rows.map((r) => r.channel_guide_number))].sort(), ['13.1', '4.1', '5.1']);
});

test('converts XMLTV timestamps with offsets to UTC unix seconds', () => {
  const kratts = rows.find((r) => r.title === 'Wild Kratts');
  assert.equal(kratts.start_time, Date.UTC(2026, 0, 6, 0, 0, 0) / 1000);
  assert.equal(kratts.end_time - kratts.start_time, 1800);
});

test('parses metadata: xmltv_ns episode numbers are 0-based, categories, new flag, program id', () => {
  const kratts = rows.find((r) => r.title === 'Wild Kratts');
  assert.equal(kratts.season, 6);
  assert.equal(kratts.episode, 13);
  assert.equal(kratts.subtitle, 'Bat Sitters');
  assert.equal(kratts.description, 'The brothers look after bats.');
  assert.equal(kratts.category, 'Children');
  assert.equal(kratts.is_new, 1);
  assert.equal(kratts.program_id, 'EP01234567.0042');
});

test('decodes standard XML entities and numeric character references', () => {
  const lo = rows.find((r) => r.title === 'Law & Order');
  assert.ok(lo, 'title with &amp; was not decoded');
  assert.equal(lo.description, 'Café <scene> — "quoted"');
});

test('does not expand entities declared in a DOCTYPE (no entity-expansion attacks)', async () => {
  const db = getDb();
  db.exec('DELETE FROM programs');
  const lol = `<?xml version="1.0"?>
<!DOCTYPE tv [
  <!ENTITY a "boom">
  <!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">
  <!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">
]>
<tv>
  <channel id="I4.1.x"><display-name>KDFW</display-name></channel>
  <programme start="20260105180000 -0600" stop="20260105183000 -0600" channel="I4.1.x">
    <title>Show &a; &c;</title>
  </programme>
</tv>`;
  await importXmltvString(lol);
  assert.equal(db.prepare('SELECT title FROM programs').get().title, 'Show &a; &c;');
});

test('keeps numeric-looking titles as strings', () => {
  assert.ok(rows.some((r) => r.title === '1.1'));
});

test('rejects non-XML input with a helpful error', async () => {
  await assert.rejects(importXmltvString('{"error":"nope"}'), /not XML/);
  await assert.rejects(importXmltvString('<html></html>'), /missing <tv>/);
});
