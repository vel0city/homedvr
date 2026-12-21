import { useState } from 'react';
import { api } from '../api.js';

/**
 * Modal for scheduling a recording or series rule from a program.
 */
export default function RecordingModal({ program, channelGuideNumber, channelName, onClose, onScheduled }) {
  const [mode, setMode] = useState('once'); // 'once' | 'series'
  const [keepCount, setKeepCount] = useState(10);
  const [newOnly, setNewOnly] = useState(true);
  const [anyChannel, setAnyChannel] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  async function schedule() {
    setLoading(true);
    setError(null);
    try {
      if (mode === 'series') {
        await api.createSeriesRule({
          title: program.title,
          channel_guide_number: anyChannel ? null : channelGuideNumber,
          keep_count: keepCount,
          record_new_only: newOnly,
        });
      } else {
        await api.scheduleRecording({
          title: program.title,
          subtitle: program.subtitle,
          description: program.description,
          channel_guide_number: channelGuideNumber,
          channel_name: channelName,
          start_time: program.start_time,
          end_time: program.end_time,
          season: program.season,
          episode: program.episode,
        });
      }
      onScheduled?.();
      onClose();
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
      <div className="bg-surface-800 border border-surface-600 rounded-lg shadow-2xl w-full max-w-md mx-4 p-5">
        <h2 className="text-white font-semibold text-lg mb-1">Record</h2>
        <p className="text-gray-400 text-sm mb-4 truncate">
          {program.title}
          {program.subtitle ? ` — ${program.subtitle}` : ''}
        </p>

        {/* Mode tabs */}
        <div className="flex rounded overflow-hidden border border-surface-600 mb-4">
          {['once', 'series'].map((m) => (
            <button
              key={m}
              onClick={() => setMode(m)}
              className={`flex-1 py-1.5 text-sm transition-colors ${
                mode === m ? 'bg-blue-600 text-white' : 'bg-surface-700 text-gray-400 hover:text-white'
              }`}
            >
              {m === 'once' ? 'Record Once' : 'Record Series'}
            </button>
          ))}
        </div>

        {mode === 'series' && (
          <div className="space-y-3 mb-4">
            <label className="flex items-center gap-2 text-sm text-gray-300 cursor-pointer">
              <input
                type="checkbox"
                checked={newOnly}
                onChange={(e) => setNewOnly(e.target.checked)}
                className="accent-blue-500"
              />
              Record new episodes only
            </label>
            <label className="flex items-center gap-2 text-sm text-gray-300 cursor-pointer">
              <input
                type="checkbox"
                checked={anyChannel}
                onChange={(e) => setAnyChannel(e.target.checked)}
                className="accent-blue-500"
              />
              Record on any channel
            </label>
            <label className="flex items-center gap-3 text-sm text-gray-300">
              Keep
              <input
                type="number"
                min={1}
                max={99}
                value={keepCount}
                onChange={(e) => setKeepCount(parseInt(e.target.value, 10) || 10)}
                className="w-16 bg-surface-700 border border-surface-600 rounded px-2 py-0.5 text-white text-sm"
              />
              episodes
            </label>
          </div>
        )}

        {mode === 'once' && (
          <div className="text-sm text-gray-400 mb-4 space-y-1">
            <p>
              Channel:{' '}
              <span className="text-white">
                {channelGuideNumber} {channelName && `· ${channelName}`}
              </span>
            </p>
            <p>
              Time:{' '}
              <span className="text-white">
                {new Date(program.start_time * 1000).toLocaleString([], {
                  weekday: 'short', month: 'short', day: 'numeric',
                  hour: 'numeric', minute: '2-digit',
                })}
              </span>
            </p>
            {program.season && program.episode && (
              <p>
                Episode:{' '}
                <span className="text-white">
                  S{String(program.season).padStart(2, '0')}E{String(program.episode).padStart(2, '0')}
                </span>
              </p>
            )}
          </div>
        )}

        {error && <p className="text-red-400 text-sm mb-3">{error}</p>}

        <div className="flex gap-2 justify-end">
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded text-sm bg-surface-700 hover:bg-surface-600 text-gray-300"
          >
            Cancel
          </button>
          <button
            onClick={schedule}
            disabled={loading}
            className="px-4 py-1.5 rounded text-sm bg-red-600 hover:bg-red-500 text-white disabled:opacity-50"
          >
            {loading ? 'Scheduling...' : mode === 'series' ? 'Add Series Rule' : 'Schedule'}
          </button>
        </div>
      </div>
    </div>
  );
}
