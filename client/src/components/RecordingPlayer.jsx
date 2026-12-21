import { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import { api } from '../api.js';

const QUALITIES = [
  { key: 'high',   label: 'High',   hint: '4 Mbps' },
  { key: 'medium', label: 'Med',    hint: '2 Mbps' },
  { key: 'low',    label: 'Low',    hint: '800k' },
];

function savedQuality() {
  try { return localStorage.getItem('homedvr:quality') ?? 'high'; } catch { return 'high'; }
}

function formatDate(ts) {
  if (!ts) return '';
  return new Date(ts * 1000).toLocaleDateString([], {
    weekday: 'short', month: 'short', day: 'numeric',
  });
}

export default function RecordingPlayer({ recording }) {
  const videoRef   = useRef(null);
  const hlsRef     = useRef(null);
  const [status, setStatus]   = useState('idle');
  const [errorMsg, setErrorMsg] = useState(null);
  const [quality, setQuality] = useState(savedQuality);
  // Bumped by Retry so the playback effect re-runs with the same recording/quality
  const [attempt, setAttempt] = useState(0);

  function changeQuality(q) {
    if (q === quality) return;
    setQuality(q);
    try { localStorage.setItem('homedvr:quality', q); } catch {}
  }

  useEffect(() => {
    if (!recording || !videoRef.current) return;

    setStatus('loading');
    setErrorMsg(null);

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    const src = api.recordingStreamUrl(recording.id, quality);

    if (Hls.isSupported()) {
      const hls = new Hls({
        // VOD-tuned config: more buffer, no live-sync, longer manifest timeout
        maxBufferLength: 60,
        maxMaxBufferLength: 120,
        liveSyncDuration: undefined,
        manifestLoadingTimeOut: 30000,
        manifestLoadingMaxRetry: 4,
        manifestLoadingRetryDelay: 1500,
      });

      hls.loadSource(src);
      hls.attachMedia(videoRef.current);

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        setStatus('playing');
        videoRef.current.play().catch(() => {});
      });

      hls.on(Hls.Events.ERROR, (_, data) => {
        if (data.fatal) {
          setStatus('error');
          setErrorMsg(`${data.type}: ${data.details}`);
          hls.destroy();
          hlsRef.current = null;
        }
      });

      hlsRef.current = hls;
    } else if (videoRef.current.canPlayType('application/vnd.apple.mpegurl')) {
      videoRef.current.src = src;
      videoRef.current.addEventListener('loadedmetadata', () => {
        setStatus('playing');
        videoRef.current.play().catch(() => {});
      }, { once: true });
    } else {
      setStatus('error');
      setErrorMsg('HLS playback is not supported in this browser.');
    }

    return () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  // Keyed on the id, not the object: the Recordings page re-fetches the list every
  // few seconds while conversions run, and a new object must not restart playback.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording?.id, quality, attempt]);

  if (!recording) {
    return (
      <div className="flex items-center justify-center h-full text-gray-500 text-sm">
        Select an episode to watch
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* Video */}
      <div className="relative w-full bg-black rounded-lg overflow-hidden" style={{ aspectRatio: '16/9' }}>
        <video ref={videoRef} className="w-full h-full" controls playsInline />

        {status === 'loading' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/80 pointer-events-none">
            <div className="w-8 h-8 border-2 border-blue-500 border-t-transparent rounded-full animate-spin mb-3" />
            <p className="text-gray-400 text-sm">Transcoding…</p>
            <p className="text-gray-600 text-xs mt-1">First load takes a few seconds</p>
          </div>
        )}

        {status === 'error' && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/80">
            <div className="text-center px-6">
              <p className="text-red-400 text-sm mb-2">{errorMsg}</p>
              <button
                className="text-xs text-gray-400 underline"
                onClick={() => setAttempt((n) => n + 1)}
              >
                Retry
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Quality selector */}
      <div className="flex items-center justify-end gap-1.5 mt-1.5">
        <span className="text-xs text-gray-500 mr-1">Quality</span>
        {QUALITIES.map(({ key, label, hint }) => (
          <button
            key={key}
            title={hint}
            onClick={() => changeQuality(key)}
            className={`text-xs px-2.5 py-0.5 rounded border transition-colors ${
              quality === key
                ? 'bg-blue-600 border-blue-500 text-white'
                : 'border-gray-700 text-gray-400 hover:text-gray-200 hover:border-gray-500'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Recording metadata */}
      <div className="mt-4 min-w-0">
        <h2 className="text-white font-semibold text-base leading-tight truncate">
          {recording.title}
        </h2>
        {recording.subtitle && (
          <p className="text-gray-400 text-sm mt-0.5 truncate">{recording.subtitle}</p>
        )}
        <p className="text-gray-500 text-xs mt-1">
          {recording.channel_name || recording.channel_guide_number}
          {recording.start_time ? ` · ${formatDate(recording.start_time)}` : ''}
          {recording.season && recording.episode
            ? ` · S${String(recording.season).padStart(2,'0')}E${String(recording.episode).padStart(2,'0')}`
            : ''}
        </p>
        {recording.description && (
          <p className="text-gray-500 text-sm mt-2 leading-relaxed line-clamp-3">
            {recording.description}
          </p>
        )}
      </div>
    </div>
  );
}
