# HomeDVR

A web-based DVR frontend for the **HD Homerun FLEX 4K**. Watch live OTA TV, browse the program guide, and schedule/manage recordings — all from a browser.

## Features

- **Live TV** — tuner stream transcoded on the fly to H.264/AAC HLS by FFmpeg, played in-browser via hls.js
- **Program Guide** — time-grid EPG from Schedules Direct (optional paid), an XMLTV file, or SiliconDust's free HDHomeRun guide (automatic fallback)
- **Recordings** — one-off or series rules. With USB storage on the FLEX 4K, recordings are scheduled **on the device** and happen even when this server is off; otherwise FFmpeg records locally
- **Series rules** — kept in the app; matching airings are pushed to the device as individual recordings (works without a paid HDHomeRun DVR subscription)
- **H.264 library** — local recordings, and device recordings for series with *Save to server* on, are converted to H.264 MKV (all audio tracks + SRT closed captions) for playback elsewhere, e.g. a Google TV player

## Requirements

- **Node.js** 24+ (`node --version`; uses the built-in `node:sqlite`)
- **FFmpeg** in `$PATH` (`ffmpeg -version`)
- HD Homerun FLEX 4K reachable at `hdhomerun.local` (or set `HDHOMERUN_HOST` to its IP — recommended, mDNS doesn't cross VPNs)

### Install Node.js (if needed)

```bash
curl -fsSL https://deb.nodesource.com/setup_lts.x | sudo -E bash -
sudo apt-get install -y nodejs
```

### Install FFmpeg (if needed)

```bash
sudo apt-get install -y ffmpeg
```

## Setup

```bash
# 1. Clone and install dependencies
npm install

# 2. Copy config
cp .env.example .env

# 3. Edit .env if your device isn't at hdhomerun.local
nano .env

# 4. Start development server
npm run dev
# App: http://localhost:5173
# API: http://localhost:3001
```

On first launch, open the app and click **Sync from device** in the channel list (or visit Live TV — it auto-syncs).

## EPG / Guide Data

The guide is empty until you provide an XMLTV file. The recommended free option is **Zap2XML**.

### Option A — Zap2XML (free, requires Zap2it account)

1. Create a free account at [zap2it.com](https://tvlistings.zap2it.com)
2. Download Zap2XML: [zap2xml.aracdata.com](http://zap2xml.aracdata.com)
3. Run it (requires Perl):

```bash
# Install Perl dependencies
sudo apt-get install -y perl libxml-simple-perl

# Generate XMLTV file (DFW ZIP 75201, 7-day guide)
perl zap2xml.pl -u your@email.com -p yourpassword -c US -z 75201 -o xmltv.xml
```

4. Set `XMLTV_FILE=./xmltv.xml` in `.env` (this is the default)
5. The app reloads the XMLTV file every 60 minutes automatically
6. Set up a cron job to regenerate it daily:

```bash
# Run nightly at 2 AM
0 2 * * * cd /path/to/homedvr && perl zap2xml.pl -u email -p pass -c US -z 75201 -o xmltv.xml
```

### Option B — Schedules Direct ($25/year, more reliable)

1. Create account at [schedulesdirect.org](https://www.schedulesdirect.org)
2. Add your lineup (OTA → ZIP code → select DFW stations)
3. Add to `.env`:

```
SD_USERNAME=yourusername
SD_PASSWORD_SHA1=   # echo -n "yourpassword" | sha1sum | cut -d' ' -f1
SD_LINEUP=USA-OTA-75201
```

Schedules Direct takes priority over XMLTV when configured.

### Option C — WebGrab+Plus (free, no account needed)

WebGrab+Plus scrapes various sources and outputs XMLTV. See [webgrabplus.com](http://webgrabplus.com) for setup.

## Production Build

```bash
npm run build   # builds client into server/public/
npm start       # serves everything from port 3001
```

## Device Storage (USB Recording)

If a USB drive is attached to the FLEX 4K, the device's `discover.json` includes a `StorageURL` and the app schedules recordings on the device's own DVR record engine, so they happen even when this server is down.

How it works (see `server/recordings/hdhr-dvr.js`):

- The device has **no local scheduling API**. Recording rules live in SiliconDust's cloud (`api.hdhomerun.com/api/recording_rules`), authenticated with the `DeviceAuth` token from the device's `discover.json`. After any rule change the app POSTs `<device>/recording_events.post?sync` so the record engine picks it up.
- **Without a paid HDHomeRun DVR subscription**, SiliconDust accepts *series* rules but the device never schedules them. *One-time* rules (single airing, ≤ 3 days ahead) work for free. So by default:
  - Series rules are stored in this app.
  - Every minute, each rule is matched against the guide and every matching airing within the next ~3 days is pushed to the device as a one-time rule (using SiliconDust's own start time for that airing).
  - **The server must run at least every couple of days** to keep pushing new airings. Once pushed, the device records on its own.
  - Cancelling an upcoming airing removes its device rule and it stays skipped.
- With a DVR subscription, set `HDHR_DVR_SERIES_RULES=1` to push real series rules instead.
- The *Upcoming* tab mirrors SiliconDust's `upcoming_recordings` list; finished recordings are imported from the device's `recorded_files.json` every 5 minutes.
- Without device storage, FFmpeg records locally (`-c copy` of the tuner stream). Device request failures are reported, never silently replaced by FFmpeg.

## H.264 Conversion / Save to Server

`server/recordings/transcode-queue.js` converts recordings to **H.264 MKV** in the background (one job at a time, at low CPU priority, state kept in the DB so it survives restarts):

- **Local FFmpeg recordings** are converted when they finish; the MKV replaces the raw `.ts` after its codec and duration are verified.
- **Device recordings** are downloaded and converted for series with **Save to server** turned on (toggle in *Recordings → Series Rules*). Episodes already on the device are included. The device copy is kept; the app plays the local copy when present.
- Output: source resolution (interlaced sources deinterlaced), every audio track copied as broadcast (AC-3 incl. 5.1, language tags), closed captions as an SRT subtitle track extracted from the source. Captions are *not* re-embedded in the H.264 stream: ffmpeg loses most caption data doing that with interlaced MPEG-2.
- Files: `recordings/<Show>/<Show> S01E02.mkv`, or `recordings/<Show> YYYY-MM-DD HHMM.mkv` without episode numbers.
- Settings: `TRANSCODE_CRF` (default 21), `TRANSCODE_PRESET` (default `veryfast`), `TRANSCODE_NICE` (default 15). See `.env.example`.
- Encoding is CPU-bound (libx264). Live encoding during capture isn't attempted: on a low-end CPU, 1080i barely encodes at 1× real time.

## Troubleshooting

- **VPN / remote server:** the device is reached by plain HTTP to `HDHOMERUN_HOST`, and all endpoints worked from a routed VPN subnet in testing. If the device is unreachable, device sync now skips that run instead of treating the library as empty.
- **WSL2:** `/dev/dri` may exist but VAAPI hardware encoding typically fails, so encoding falls back to libx264.
- **Recording deleted from the library** deletes it on the device too (and any local copy).

## Project Structure

```
server/
  index.js              Express entry point
  hdhomerun.js          HD Homerun API client
  db.js                 SQLite schema + helpers
  transcoder.js         Live TV / recording playback (on-the-fly HLS)
  epg/
    xmltv.js            XMLTV file parser
    schedulesdirect.js  Schedules Direct client
    hdhomerun-guide.js  SiliconDust free guide (fallback)
    index.js            EPG manager + cache
  recordings/
    ffmpeg.js           FFmpeg-based local recording + file naming
    device.js           Device recorded-files listing
    hdhr-dvr.js         HDHomeRun DVR: cloud rules, record-engine sync, deletes
    device-sync.js      Imports device recordings, mirrors upcoming list
    manager.js          Scheduling (device one-time rules or FFmpeg), series rules
    scheduler.js        Cron tick
    transcode-queue.js  Background H.264 MKV conversion / Save to server
  routes/               Express route handlers (async-router.js: Express 4 async error safety)
client/src/
  pages/                LiveTV, Guide, Recordings
  components/           Player, GuideGrid, ChannelSidebar, etc.
test/                   node:test suites (file naming, XMLTV import, series rules)
recordings/             Local recording files (gitignored)
```

## Development

```bash
npm run lint   # ESLint
npm test       # node:test against an in-memory database; no device or network needed
npm run build  # production client build
```

GitHub Actions runs all three on every push and pull request (Node 24 and 26).

## License

[MIT](LICENSE)
