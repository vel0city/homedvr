import { asyncRouter } from './async-router.js';
import { getSetting, setSetting } from '../db.js';
import { discoverDevice, syncChannels } from '../hdhomerun.js';
import { listDeviceRecordings, isDeviceStorageAvailable, NoDeviceStorageError } from '../recordings/device.js';

const router = asyncRouter();

// GET /api/settings  — return all settings + device status
router.get('/', async (req, res) => {
  let device = null;
  let deviceStorage = false;

  try {
    device = await discoverDevice();
    deviceStorage = await isDeviceStorageAvailable();
  } catch (e) {
    // Device unreachable
  }

  res.json({
    device,
    deviceStorage,
    hdhomerunHost: process.env.HDHOMERUN_HOST || 'hdhomerun.local',
    epgSource: process.env.SD_USERNAME ? 'schedules_direct' : 'xmltv',
    xmltvFile: process.env.XMLTV_FILE || './xmltv.xml',
  });
});

// GET /api/settings/device-recordings  — list files stored on device
router.get('/device-recordings', async (req, res) => {
  try {
    const recs = await listDeviceRecordings();
    res.json(recs);
  } catch (e) {
    if (e instanceof NoDeviceStorageError) return res.json([]);
    res.status(500).json({ error: e.message });
  }
});

export default router;
