const BASE = '/api';

async function request(path, options = {}) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export const api = {
  // Channels
  getChannels: () => request('/channels'),
  syncChannels: () => request('/channels/sync', { method: 'POST' }),
  getChannel: (guideNumber) => request(`/channels/${guideNumber}`),
  patchChannel: (guideNumber, data) =>
    request(`/channels/${guideNumber}`, { method: 'PATCH', body: data }),

  // Guide
  getGuide: (start, end, channels) => {
    const params = new URLSearchParams({ start, end });
    if (channels) params.set('channels', channels.join(','));
    return request(`/guide?${params}`);
  },
  refreshGuide: () => request('/guide/refresh', { method: 'POST' }),

  // Recordings
  getRecordings: (status) => {
    const params = status ? `?status=${status}` : '';
    return request(`/recordings${params}`);
  },
  scheduleRecording: (data) => request('/recordings', { method: 'POST', body: data }),
  deleteRecording: (id) => request(`/recordings/${id}`, { method: 'DELETE' }),
  // (Re)queue H.264 conversion / local copy of a device recording
  transcodeRecording: (id) => request(`/recordings/${id}/transcode`, { method: 'POST' }),

  // Series rules
  getSeriesRules: () => request('/recordings/series'),
  createSeriesRule: (data) => request('/recordings/series', { method: 'POST', body: data }),
  updateSeriesRule: (id, data) =>
    request(`/recordings/series/${id}`, { method: 'PATCH', body: data }),
  deleteSeriesRule: (id) => request(`/recordings/series/${id}`, { method: 'DELETE' }),

  // Settings
  getSettings: () => request('/settings'),

  // HLS stream URLs (not JSON endpoints)
  streamUrl: (guideNumber, quality = 'high') => `${BASE}/stream/hls/${guideNumber}/${quality}/index.m3u8`,
  recordingStreamUrl: (id, quality = 'high') => `${BASE}/recordings/${id}/hls/${quality}/index.m3u8`,

  // Encoder / transcoder status
  getEncoderInfo: () => request('/stream/encoder'),

  // Artwork
  getArtwork: (title) => request(`/artwork/${encodeURIComponent(title)}`),
};
