import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useArtwork } from '../hooks/useArtwork.js';
import RecordingPlayer from '../components/RecordingPlayer.jsx';
import SeriesRuleForm, { SERIES_RULE_DEFAULTS } from '../components/SeriesRuleForm.jsx';

const STATUS_COLORS = {
  scheduled: 'text-yellow-400',
  recording: 'text-red-400',
  completed: 'text-green-400',
  failed: 'text-red-600',
  cancelled: 'text-gray-500',
};

function formatBytes(bytes) {
  if (!bytes) return '';
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function formatDateTime(ts) {
  if (!ts) return '';
  return new Date(ts * 1000).toLocaleString([], {
    weekday: 'short', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit',
  });
}

export default function Recordings() {
  const [tab, setTab] = useState('upcoming'); // upcoming | library | series
  const [recordings, setRecordings] = useState([]);
  const [seriesRules, setSeriesRules] = useState([]);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState(null);
  const [selectedRecording, setSelectedRecording] = useState(null);

  function showToast(msg, type = 'success') {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3000);
  }

  async function loadData({ silent = false } = {}) {
    if (!silent) setLoading(true);
    try {
      const [recs, rules] = await Promise.all([api.getRecordings(), api.getSeriesRules()]);
      setRecordings(recs);
      setSeriesRules(rules);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { loadData(); }, []);

  // While conversions are queued/running, refresh quietly so progress updates
  const converting = recordings.some((r) => ['queued', 'running'].includes(r.transcode_status));
  useEffect(() => {
    if (!converting) return;
    const t = setInterval(() => loadData({ silent: true }), 5000);
    return () => clearInterval(t);
  }, [converting]);

  async function retryTranscode(id) {
    try {
      await api.transcodeRecording(id);
      showToast('Conversion queued');
      loadData({ silent: true });
    } catch (e) {
      showToast(e.message, 'error');
    }
  }

  async function deleteRecording(id) {
    if (!confirm('Delete this recording?')) return;
    try {
      await api.deleteRecording(id);
      showToast('Recording deleted');
      loadData();
    } catch (e) {
      showToast(e.message, 'error');
    }
  }

  async function deleteSeriesRule(id) {
    if (!confirm('Delete this series rule? Its upcoming recordings will be cancelled. Already-recorded episodes are kept.')) return;
    try {
      await api.deleteSeriesRule(id);
      showToast('Series rule deleted');
      loadData();
    } catch (e) {
      showToast(e.message, 'error');
    }
  }

  const upcoming = recordings.filter((r) => ['scheduled', 'recording'].includes(r.status));
  const library = recordings.filter((r) => r.status === 'completed');

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Tabs */}
      <div className="flex border-b border-surface-600 bg-surface-800 shrink-0">
        {[
          { key: 'upcoming', label: `Upcoming${upcoming.length ? ` (${upcoming.length})` : ''}` },
          { key: 'library', label: `Library${library.length ? ` (${library.length})` : ''}` },
          { key: 'series', label: `Series Rules${seriesRules.length ? ` (${seriesRules.length})` : ''}` },
        ].map(({ key, label }) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`px-5 py-2.5 text-sm border-b-2 transition-colors ${
              tab === key
                ? 'border-blue-500 text-white'
                : 'border-transparent text-gray-400 hover:text-white'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'library' ? (
        /* Library: full-height split panel — episode list on the left, player on the right */
        <div className="flex-1 flex overflow-hidden">
          <div className="w-72 shrink-0 overflow-y-auto border-r border-surface-600">
            {loading
              ? <p className="text-gray-500 text-sm text-center pt-10">Loading…</p>
              : <LibraryList
                  recordings={library}
                  onDelete={deleteRecording}
                  onRetry={retryTranscode}
                  selected={selectedRecording}
                  onSelect={setSelectedRecording}
                />
            }
          </div>
          <div className="flex-1 overflow-y-auto p-5">
            <RecordingPlayer recording={selectedRecording} />
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto">
          <div className="max-w-3xl mx-auto px-4 py-4">
            {loading ? (
              <p className="text-gray-500 text-sm text-center pt-10">Loading...</p>
            ) : tab === 'upcoming' ? (
              <UpcomingList recordings={upcoming} onDelete={deleteRecording} />
            ) : (
              <SeriesList rules={seriesRules} onDelete={deleteSeriesRule} onReload={loadData} onToast={showToast} />
            )}
          </div>
        </div>
      )}

      {toast && (
        <div
          className={`fixed bottom-6 left-1/2 -translate-x-1/2 px-4 py-2 rounded shadow-lg text-sm z-50 text-white ${
            toast.type === 'error' ? 'bg-red-700' : 'bg-green-700'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}

function UpcomingRow({ rec, onDelete }) {
  const artworkUrl = useArtwork(rec.title);
  return (
    <div className="bg-surface-800 rounded-lg flex items-stretch border border-surface-600 overflow-hidden">
      {artworkUrl && (
        <img
          src={artworkUrl}
          alt=""
          className="w-14 object-cover shrink-0"
        />
      )}
      <div className="flex-1 min-w-0 flex items-start gap-3 p-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className={`text-xs font-semibold uppercase ${STATUS_COLORS[rec.status] || 'text-gray-400'}`}>
              {rec.status}
            </span>
            {rec.status === 'recording' && (
              <span className="inline-block w-2 h-2 rounded-full bg-red-500 animate-pulse" />
            )}
          </div>
          <p className="text-white font-medium leading-tight mt-0.5">{rec.title}</p>
          {rec.subtitle && <p className="text-gray-400 text-sm truncate">{rec.subtitle}</p>}
          <p className="text-gray-500 text-xs mt-1">
            {rec.channel_name || rec.channel_guide_number}
            {' · '}{formatDateTime(rec.start_time)}
          </p>
        </div>
        <button
          onClick={() => onDelete(rec.id)}
          className="shrink-0 text-xs px-2 py-1 rounded bg-surface-700 hover:bg-red-900 text-gray-400 hover:text-red-300"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

function UpcomingList({ recordings, onDelete }) {
  if (recordings.length === 0) {
    return (
      <p className="text-gray-500 text-sm text-center pt-10">
        No upcoming recordings. Add a series rule or schedule from the Guide.
      </p>
    );
  }
  return (
    <div className="space-y-2">
      {recordings.map((rec) => (
        <UpcomingRow key={rec.id} rec={rec} onDelete={onDelete} />
      ))}
    </div>
  );
}

/** Conversion / local-copy status for a library item. */
function TranscodeBadge({ rec, onRetry }) {
  const isDevice = !!rec.device_recording_id;
  const p = rec.transcode_progress;
  switch (rec.transcode_status) {
    case 'queued':
      return <span className="text-gray-400">{isDevice ? 'Queued to save' : 'Queued to convert'}</span>;
    case 'running': {
      const phase = { download: 'Downloading', captions: 'Reading captions', encode: 'Converting' }[p?.phase] || 'Starting';
      return <span className="text-blue-400">{phase}{p?.pct ? ` ${p.pct}%` : '…'}</span>;
    }
    case 'failed':
      return (
        <button
          className="text-red-400 hover:underline"
          title={rec.transcode_error || 'Conversion failed'}
          onClick={(e) => { e.stopPropagation(); onRetry(rec.id); }}
        >
          Convert failed · retry
        </button>
      );
    case 'done':
      return isDevice && rec.local_filepath
        ? <span className="text-green-400">Saved locally</span>
        : null;
    default:
      return null;
  }
}

function LibraryGroup({ title, recs, onDelete, onRetry, selected, onSelect }) {
  const artworkUrl = useArtwork(title);
  return (
    <div className="border-b border-surface-700 last:border-b-0">
      {/* Group header */}
      <div className="flex bg-surface-800 sticky top-0 z-10">
        {artworkUrl && (
          <img src={artworkUrl} alt="" className="w-12 object-cover shrink-0" />
        )}
        <div className="px-3 py-2 flex flex-col justify-center min-w-0">
          <p className="text-white text-sm font-semibold leading-tight truncate">{title}</p>
          <p className="text-gray-500 text-xs">
            {recs.length} episode{recs.length !== 1 ? 's' : ''}
          </p>
        </div>
      </div>

      {/* Episodes */}
      {recs.map((rec) => {
        const isSelected = selected?.id === rec.id;
        return (
          <div
            key={rec.id}
            onClick={() => onSelect(rec)}
            className={`flex items-center gap-2 px-3 py-2 cursor-pointer transition-colors ${
              isSelected
                ? 'bg-blue-900/50 border-l-2 border-blue-500'
                : 'hover:bg-surface-700 border-l-2 border-transparent'
            }`}
          >
            <div className="flex-1 min-w-0">
              <p className="text-sm text-white truncate leading-tight">
                {rec.season && rec.episode
                  ? `S${String(rec.season).padStart(2,'0')}E${String(rec.episode).padStart(2,'0')} · `
                  : ''}
                {rec.subtitle || formatDateTime(rec.start_time)}
              </p>
              <p className="text-xs text-gray-500 truncate">
                {formatDateTime(rec.start_time)}
                {(rec.local_filesize || rec.filesize) ? ` · ${formatBytes(rec.local_filesize || rec.filesize)}` : ''}
              </p>
              {rec.transcode_status && (
                <p className="text-xs truncate"><TranscodeBadge rec={rec} onRetry={onRetry} /></p>
              )}
            </div>
            <button
              onClick={(e) => { e.stopPropagation(); onDelete(rec.id); }}
              className="shrink-0 text-gray-600 hover:text-red-400 text-xs px-1 transition-colors"
              title="Delete"
            >
              ✕
            </button>
          </div>
        );
      })}
    </div>
  );
}

function LibraryList({ recordings, onDelete, onRetry, selected, onSelect }) {
  if (recordings.length === 0) {
    return <p className="text-gray-500 text-sm text-center pt-10">No completed recordings yet.</p>;
  }

  const groups = {};
  for (const rec of recordings) {
    if (!groups[rec.title]) groups[rec.title] = [];
    groups[rec.title].push(rec);
  }

  return (
    <div>
      {Object.entries(groups).map(([title, recs]) => (
        <LibraryGroup
          key={title}
          title={title}
          recs={recs}
          onDelete={onDelete}
          onRetry={onRetry}
          selected={selected}
          onSelect={onSelect}
        />
      ))}
    </div>
  );
}

/** Rule fields whose new value differs from the stored one (booleans are stored as 0/1). */
function changedRuleFields(rule, values) {
  const changes = {};
  for (const [key, val] of Object.entries(values)) {
    const old = rule[key] ?? SERIES_RULE_DEFAULTS[key];
    const same = typeof val === 'boolean' ? Boolean(old) === val : old === val;
    if (!same) changes[key] = val;
  }
  return changes;
}

function EditSeriesModal({ rule, onClose, onSaved }) {
  async function save(values) {
    const changes = changedRuleFields(rule, values);
    if (Object.keys(changes).length > 0) await api.updateSeriesRule(rule.id, changes);
    onSaved();
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="bg-surface-800 border border-surface-600 rounded-xl shadow-2xl w-full max-w-lg mx-4 p-5 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center gap-2 mb-4">
          <div className="flex-1 min-w-0">
            <h2 className="text-white font-semibold text-base leading-tight">Edit Series Rule</h2>
            <p className="text-gray-400 text-sm truncate">{rule.title}</p>
          </div>
          <button
            onClick={onClose}
            className="text-gray-500 hover:text-white text-xl leading-none shrink-0"
            aria-label="Close"
          >
            ✕
          </button>
        </div>
        <SeriesRuleForm initial={rule} submitLabel="Save Changes" onSubmit={save} onCancel={onClose} />
      </div>
    </div>
  );
}

function SeriesList({ rules, onDelete, onReload, onToast }) {
  const [editing, setEditing] = useState(null);

  async function toggleSkipDups(rule) {
    try {
      await api.updateSeriesRule(rule.id, { skip_duplicates: !rule.skip_duplicates });
      onReload();
    } catch (e) {
      console.error(e);
    }
  }

  async function toggleSyncLocal(rule) {
    try {
      await api.updateSeriesRule(rule.id, { sync_local: !rule.sync_local });
      onReload();
    } catch (e) {
      console.error(e);
    }
  }

  if (rules.length === 0) {
    return (
      <p className="text-gray-500 text-sm text-center pt-10">
        No series rules. Click a program in the Guide and choose "Record Series".
      </p>
    );
  }

  return (
    <div className="space-y-2">
      {rules.map((rule) => (
        <div key={rule.id} className="bg-surface-800 rounded-lg p-3 border border-surface-600 flex items-start gap-3">
          <div className="flex-1 min-w-0">
            <p className="text-white font-medium">{rule.title}</p>
            <div className="flex flex-wrap gap-3 mt-1">
              <span className="text-xs text-gray-400">
                Channel: {rule.channel_guide_number || 'Any'}
              </span>
              <span className="text-xs text-gray-400">
                Keep: {rule.keep_count} episodes
              </span>
              <button
                onClick={() => toggleSkipDups(rule)}
                className={`text-xs ${rule.skip_duplicates ? 'text-green-400' : 'text-gray-500'}`}
              >
                {rule.skip_duplicates ? 'New only' : 'All airings'}
              </button>
              <button
                onClick={() => toggleSyncLocal(rule)}
                className={`text-xs ${rule.sync_local ? 'text-green-400' : 'text-gray-500'}`}
                title="Copy this show's HDHomeRun recordings to the server as H.264 MKV"
              >
                {rule.sync_local ? 'Save to server: on' : 'Save to server: off'}
              </button>
              <span className="text-xs text-gray-500">
                {rule.scheduled_count} scheduled · {rule.completed_count} recorded
                {rule.sync_local && (rule.saved_local_count || rule.device_only_count)
                  ? ` · ${rule.saved_local_count} saved locally${rule.device_only_count ? `, ${rule.device_only_count} pending` : ''}`
                  : ''}
              </span>
            </div>
          </div>
          <button
            onClick={() => setEditing(rule)}
            className="shrink-0 text-xs px-2 py-1 rounded bg-surface-700 hover:bg-surface-600 text-gray-400 hover:text-white"
          >
            Edit
          </button>
          <button
            onClick={() => onDelete(rule.id)}
            className="shrink-0 text-xs px-2 py-1 rounded bg-surface-700 hover:bg-red-900 text-gray-400 hover:text-red-300"
          >
            Delete
          </button>
        </div>
      ))}
      {editing && (
        <EditSeriesModal
          rule={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onToast('Series rule updated');
            onReload();
          }}
        />
      )}
    </div>
  );
}
