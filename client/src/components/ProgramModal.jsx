import { useState } from 'react';
import { api } from '../api.js';
import { useArtwork } from '../hooks/useArtwork.js';

function formatTime(ts) {
  return new Date(ts * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function formatDate(ts) {
  return new Date(ts * 1000).toLocaleDateString([], {
    weekday: 'short', month: 'short', day: 'numeric',
  });
}

function formatDuration(secs) {
  const m = Math.round(secs / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem ? `${h}h ${rem}m` : `${h}h`;
}

const PADDING_OPTIONS = [0, 1, 2, 5, 10, 15, 30];

// ─── Detail view ────────────────────────────────────────────────────────────

function DetailView({ program, channel, onTune, onRecordOnce, onRecordSeries, onClose, scheduling }) {
  const duration = program.end_time - program.start_time;
  const artworkUrl = useArtwork(program.title);

  return (
    <>
      {/* Header */}
      <div className="flex items-start gap-3 mb-4">
        {artworkUrl && (
          <img
            src={artworkUrl}
            alt=""
            className="w-20 rounded object-cover shrink-0 self-start"
            style={{ aspectRatio: '2/3' }}
          />
        )}
        <div className="flex-1 min-w-0">
          <h2 className="text-white font-semibold text-lg leading-tight">{program.title}</h2>
          {program.subtitle && (
            <p className="text-gray-400 text-sm mt-0.5 leading-tight">{program.subtitle}</p>
          )}
          {program.category && (
            <span className="inline-block mt-1.5 text-[11px] px-2 py-0.5 rounded-full bg-surface-600 text-gray-300">
              {program.category}
            </span>
          )}
        </div>
        <button
          onClick={onClose}
          className="text-gray-500 hover:text-white text-xl leading-none shrink-0 mt-0.5"
          aria-label="Close"
        >
          ✕
        </button>
      </div>

      {/* Metadata */}
      <div className="space-y-1 text-sm mb-4">
        <div className="flex gap-2 text-gray-400">
          <span className="text-gray-500 w-20 shrink-0">Channel</span>
          <span className="text-white">
            {channel.guide_number} · {channel.guide_name}
          </span>
        </div>
        <div className="flex gap-2 text-gray-400">
          <span className="text-gray-500 w-20 shrink-0">Time</span>
          <span className="text-white">
            {formatDate(program.start_time)} · {formatTime(program.start_time)}–{formatTime(program.end_time)}
            <span className="text-gray-500 ml-1">({formatDuration(duration)})</span>
          </span>
        </div>
        {program.season && program.episode && (
          <div className="flex gap-2 text-gray-400">
            <span className="text-gray-500 w-20 shrink-0">Episode</span>
            <span className="text-white">
              S{String(program.season).padStart(2, '0')}E{String(program.episode).padStart(2, '0')}
            </span>
          </div>
        )}
        {program.original_air_date && (
          <div className="flex gap-2 text-gray-400">
            <span className="text-gray-500 w-20 shrink-0">First aired</span>
            <span className="text-white">{program.original_air_date}</span>
          </div>
        )}
        {program.is_new === 1 && (
          <div className="flex gap-2">
            <span className="text-gray-500 w-20 shrink-0" />
            <span className="text-xs px-2 py-0.5 rounded-full bg-blue-800 text-blue-200">New</span>
          </div>
        )}
      </div>

      {/* Description */}
      {program.description && (
        <p className="text-sm text-gray-300 leading-relaxed mb-5">{program.description}</p>
      )}

      {/* Actions */}
      <div className="flex gap-2 flex-wrap">
        <button
          onClick={onTune}
          className="flex-1 min-w-[80px] py-2 rounded text-sm font-medium bg-blue-600 hover:bg-blue-500 text-white transition-colors"
        >
          Tune
        </button>
        <button
          onClick={onRecordOnce}
          disabled={scheduling}
          className="flex-1 min-w-[100px] py-2 rounded text-sm font-medium bg-red-700 hover:bg-red-600 text-white disabled:opacity-50 transition-colors"
        >
          {scheduling ? 'Scheduling…' : 'Record Once'}
        </button>
        <button
          onClick={onRecordSeries}
          className="flex-1 min-w-[120px] py-2 rounded text-sm font-medium bg-surface-600 hover:bg-surface-500 text-white transition-colors"
        >
          Record Series →
        </button>
      </div>
    </>
  );
}

// ─── Series rule form view ───────────────────────────────────────────────────

function SeriesView({ program, channel, onBack, onSaved, onClose }) {
  const [anyChannel, setAnyChannel]       = useState(false);
  const [paddingBefore, setPaddingBefore] = useState(0);
  const [paddingAfter, setPaddingAfter]   = useState(0);
  const [skipDups, setSkipDups]           = useState(true);
  const [keepCount, setKeepCount]         = useState(10);
  const [priority, setPriority]           = useState(5);
  const [loading, setLoading]             = useState(false);
  const [error, setError]                 = useState(null);

  async function save() {
    setLoading(true);
    setError(null);
    try {
      await api.createSeriesRule({
        title: program.title,
        channel_guide_number: anyChannel ? null : channel.guide_number,
        keep_count: keepCount,
        record_new_only: 0,
        padding_before: paddingBefore,
        padding_after: paddingAfter,
        skip_duplicates: skipDups,
        priority,
      });
      onSaved();
    } catch (e) {
      setError(e.message);
      setLoading(false);
    }
  }

  return (
    <>
      {/* Header */}
      <div className="flex items-center gap-2 mb-4">
        <button
          onClick={onBack}
          className="text-gray-400 hover:text-white text-sm"
          aria-label="Back"
        >
          ← Back
        </button>
        <div className="flex-1 min-w-0">
          <h2 className="text-white font-semibold text-base leading-tight">Record Series</h2>
          <p className="text-gray-400 text-sm truncate">{program.title}</p>
        </div>
        <button
          onClick={onClose}
          className="text-gray-500 hover:text-white text-xl leading-none shrink-0"
          aria-label="Close"
        >
          ✕
        </button>
      </div>

      <div className="space-y-4 mb-5">
        {/* Channel */}
        <div>
          <p className="text-xs text-gray-500 uppercase tracking-wide mb-1.5">Channel</p>
          <div className="flex rounded overflow-hidden border border-surface-600">
            {[false, true].map((isAny) => (
              <button
                key={String(isAny)}
                onClick={() => setAnyChannel(isAny)}
                className={`flex-1 py-1.5 text-sm transition-colors ${
                  anyChannel === isAny
                    ? 'bg-blue-600 text-white'
                    : 'bg-surface-700 text-gray-400 hover:text-white'
                }`}
              >
                {isAny ? 'Any channel' : `This channel (${channel.guide_number})`}
              </button>
            ))}
          </div>
        </div>

        {/* Padding */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-xs text-gray-500 uppercase tracking-wide block mb-1.5">
              Padding Before
            </label>
            <select
              value={paddingBefore}
              onChange={(e) => setPaddingBefore(Number(e.target.value))}
              className="w-full bg-surface-700 border border-surface-600 rounded px-2 py-1.5 text-white text-sm"
            >
              {PADDING_OPTIONS.map((m) => (
                <option key={m} value={m}>{m === 0 ? 'None' : `${m} min`}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-xs text-gray-500 uppercase tracking-wide block mb-1.5">
              Padding After
            </label>
            <select
              value={paddingAfter}
              onChange={(e) => setPaddingAfter(Number(e.target.value))}
              className="w-full bg-surface-700 border border-surface-600 rounded px-2 py-1.5 text-white text-sm"
            >
              {PADDING_OPTIONS.map((m) => (
                <option key={m} value={m}>{m === 0 ? 'None' : `${m} min`}</option>
              ))}
            </select>
          </div>
        </div>

        {/* Options */}
        <div>
          <p className="text-xs text-gray-500 uppercase tracking-wide mb-1.5">Recording Options</p>
          <div className="space-y-2">
            <label className="flex items-center gap-2.5 text-sm text-gray-300 cursor-pointer">
              <input
                type="checkbox"
                checked={skipDups}
                onChange={(e) => setSkipDups(e.target.checked)}
                className="accent-blue-500 w-4 h-4"
              />
              New episodes only (skip episodes already in library)
            </label>
          </div>
        </div>

        {/* Keep count */}
        <div className="flex items-center gap-3">
          <label className="text-sm text-gray-300 shrink-0">Keep</label>
          <input
            type="number"
            min={1}
            max={99}
            value={keepCount}
            onChange={(e) => setKeepCount(parseInt(e.target.value, 10) || 10)}
            className="w-16 bg-surface-700 border border-surface-600 rounded px-2 py-1.5 text-white text-sm"
          />
          <span className="text-sm text-gray-400">episodes</span>
        </div>

        {/* Priority */}
        <div>
          <p className="text-xs text-gray-500 uppercase tracking-wide mb-1.5">
            Priority <span className="text-gray-600 normal-case">({priority})</span>
          </p>
          <div className="flex items-center gap-2">
            <span className="text-xs text-gray-500">Low</span>
            <input
              type="range"
              min={1}
              max={10}
              value={priority}
              onChange={(e) => setPriority(Number(e.target.value))}
              className="flex-1 accent-blue-500"
            />
            <span className="text-xs text-gray-500">High</span>
          </div>
        </div>
      </div>

      {error && <p className="text-red-400 text-sm mb-3">{error}</p>}

      <div className="flex gap-2 justify-end">
        <button
          onClick={onBack}
          className="px-4 py-2 rounded text-sm bg-surface-700 hover:bg-surface-600 text-gray-300 transition-colors"
        >
          Cancel
        </button>
        <button
          onClick={save}
          disabled={loading}
          className="px-4 py-2 rounded text-sm font-medium bg-red-600 hover:bg-red-500 text-white disabled:opacity-50 transition-colors"
        >
          {loading ? 'Saving…' : 'Save Series Rule'}
        </button>
      </div>
    </>
  );
}

// ─── Main modal ──────────────────────────────────────────────────────────────

export default function ProgramModal({ program, channel, onClose, onTune, onScheduled }) {
  const [view, setView]           = useState('detail'); // 'detail' | 'series'
  const [scheduling, setScheduling] = useState(false);
  const [error, setError]         = useState(null);

  async function handleRecordOnce() {
    setScheduling(true);
    setError(null);
    try {
      await api.scheduleRecording({
        title: program.title,
        subtitle: program.subtitle,
        description: program.description,
        channel_guide_number: channel.guide_number,
        channel_name: channel.guide_name,
        start_time: program.start_time,
        end_time: program.end_time,
        season: program.season,
        episode: program.episode,
      });
      onScheduled?.('Recording scheduled');
      onClose();
    } catch (e) {
      setError(e.message);
      setScheduling(false);
    }
  }

  function handleSaved() {
    onScheduled?.('Series rule saved');
    onClose();
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="bg-surface-800 border border-surface-600 rounded-xl shadow-2xl w-full max-w-lg mx-4 p-5 max-h-[90vh] overflow-y-auto">
        {error && view === 'detail' && (
          <div className="mb-3 text-red-400 text-sm bg-red-900/30 rounded px-3 py-2">{error}</div>
        )}
        {view === 'detail' ? (
          <DetailView
            program={program}
            channel={channel}
            onTune={onTune}
            onRecordOnce={handleRecordOnce}
            onRecordSeries={() => setView('series')}
            onClose={onClose}
            scheduling={scheduling}
          />
        ) : (
          <SeriesView
            program={program}
            channel={channel}
            onBack={() => setView('detail')}
            onSaved={handleSaved}
            onClose={onClose}
          />
        )}
      </div>
    </div>
  );
}
