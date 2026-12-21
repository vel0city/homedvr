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

export default function Player({ guideNumber, title }) {
  const videoRef = useRef(null);
  const hlsRef = useRef(null);
  const [status, setStatus] = useState('idle'); // idle | loading | playing | error
  const [errorMsg, setErrorMsg] = useState(null);
  const [quality, setQuality] = useState(savedQuality);
  // Bumped by Retry so the playback effect re-runs with the same channel/quality
  const [attempt, setAttempt] = useState(0);

  function changeQuality(q) {
    if (q === quality) return;
    setQuality(q);
    try { localStorage.setItem('homedvr:quality', q); } catch {}
  }

  useEffect(() => {
    if (!guideNumber || !videoRef.current) return;

    setStatus('loading');
    setErrorMsg(null);

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    const src = api.streamUrl(guideNumber, quality);

    if (Hls.isSupported()) {
      const hls = new Hls({
        liveSyncDurationCount: 3,
        liveMaxLatencyDurationCount: 6,
        maxBufferLength: 20,
        lowLatencyMode: false,
        // Allow extra time for FFmpeg startup on first load
        manifestLoadingTimeOut: 25000,
        manifestLoadingMaxRetry: 3,
        manifestLoadingRetryDelay: 1000,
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
      // Native HLS (Safari / iOS)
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
  }, [guideNumber, quality, attempt]);

  return (
    <div>
      <div className="relative w-full bg-black" style={{ aspectRatio: '16/9' }}>
        <video
          ref={videoRef}
          className="w-full h-full"
          controls
          playsInline
        />

        {/* Loading overlay */}
        {status === 'loading' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/80 pointer-events-none">
            <div className="w-8 h-8 border-2 border-blue-500 border-t-transparent rounded-full animate-spin mb-3" />
            <p className="text-gray-400 text-sm">Starting stream…</p>
            <p className="text-gray-600 text-xs mt-1">First load takes a few seconds</p>
          </div>
        )}

        {/* Error overlay */}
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

        {/* Empty state */}
        {!guideNumber && (
          <div className="absolute inset-0 flex items-center justify-center bg-surface-900">
            <p className="text-gray-500 text-sm">Select a channel to watch</p>
          </div>
        )}

        {/* Now-playing title */}
        {title && guideNumber && status === 'playing' && (
          <div className="absolute bottom-0 left-0 right-0 px-3 py-1.5 bg-gradient-to-t from-black/70 to-transparent pointer-events-none">
            <p className="text-sm text-white font-medium truncate">{title}</p>
          </div>
        )}
      </div>

      {/* Quality selector — shown whenever a channel is selected */}
      {guideNumber && (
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
      )}
    </div>
  );
}
