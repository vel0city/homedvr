import { useEffect, useState } from 'react';
import { api } from '../api.js';

const PADDING_OPTIONS = [0, 1, 2, 5, 10, 15, 30];

export const SERIES_RULE_DEFAULTS = {
  channel_guide_number: null,
  padding_before: 0,
  padding_after: 0,
  skip_duplicates: true,
  keep_count: 10,
  priority: 5,
  sync_local: false,
};

const inputClass = 'w-full bg-surface-700 border border-surface-600 rounded px-2 py-1.5 text-white text-sm';
const labelClass = 'text-xs text-gray-500 uppercase tracking-wide block mb-1.5';

/**
 * Settings form shared by "Record Series" (create) and the Series Rules tab (edit).
 * `onSubmit(values)` may throw; its message is shown under the form.
 */
export default function SeriesRuleForm({ initial, submitLabel, onSubmit, onCancel }) {
  const start = { ...SERIES_RULE_DEFAULTS, ...initial };
  const [channel, setChannel]             = useState(start.channel_guide_number || '');
  const [paddingBefore, setPaddingBefore] = useState(start.padding_before);
  const [paddingAfter, setPaddingAfter]   = useState(start.padding_after);
  const [skipDups, setSkipDups]           = useState(Boolean(start.skip_duplicates));
  const [syncLocal, setSyncLocal]         = useState(Boolean(start.sync_local));
  // Kept as text so the field can be cleared while typing; validated on save
  const [keepCount, setKeepCount]         = useState(String(start.keep_count));
  const [priority, setPriority]           = useState(start.priority);
  const [channels, setChannels]           = useState([]);
  const [saving, setSaving]               = useState(false);
  const [error, setError]                 = useState(null);

  useEffect(() => {
    api.getChannels().then(setChannels).catch(console.error);
  }, []);

  // Make sure the rule's current channel is listed even before (or without) the channel list
  const channelOptions = channels.some((c) => c.guide_number === start.channel_guide_number)
    || !start.channel_guide_number
    ? channels
    : [{ guide_number: start.channel_guide_number, guide_name: '' }, ...channels];

  async function save() {
    const keep = Number(keepCount);
    if (!Number.isInteger(keep) || keep < 1 || keep > 99) {
      setError('Keep must be a whole number from 1 to 99');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSubmit({
        channel_guide_number: channel || null,
        padding_before: paddingBefore,
        padding_after: paddingAfter,
        skip_duplicates: skipDups,
        keep_count: keep,
        priority,
        sync_local: syncLocal,
      });
    } catch (e) {
      setError(e.message);
      setSaving(false);
    }
  }

  return (
    <>
      <div className="space-y-4 mb-5">
        {/* Channel */}
        <div>
          <label className={labelClass} htmlFor="series-channel">Channel</label>
          <select
            id="series-channel"
            value={channel}
            onChange={(e) => setChannel(e.target.value)}
            className={inputClass}
          >
            <option value="">Any channel</option>
            {channelOptions.map((c) => (
              <option key={c.guide_number} value={c.guide_number}>
                {c.guide_number}{c.guide_name ? ` ${c.guide_name}` : ''}
              </option>
            ))}
          </select>
        </div>

        {/* Padding */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelClass} htmlFor="series-pad-before">Padding Before</label>
            <select
              id="series-pad-before"
              value={paddingBefore}
              onChange={(e) => setPaddingBefore(Number(e.target.value))}
              className={inputClass}
            >
              {PADDING_OPTIONS.map((m) => (
                <option key={m} value={m}>{m === 0 ? 'None' : `${m} min`}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelClass} htmlFor="series-pad-after">Padding After</label>
            <select
              id="series-pad-after"
              value={paddingAfter}
              onChange={(e) => setPaddingAfter(Number(e.target.value))}
              className={inputClass}
            >
              {PADDING_OPTIONS.map((m) => (
                <option key={m} value={m}>{m === 0 ? 'None' : `${m} min`}</option>
              ))}
            </select>
          </div>
        </div>

        {/* Options */}
        <div>
          <p className={labelClass}>Recording Options</p>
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
            <label className="flex items-center gap-2.5 text-sm text-gray-300 cursor-pointer">
              <input
                type="checkbox"
                checked={syncLocal}
                onChange={(e) => setSyncLocal(e.target.checked)}
                className="accent-blue-500 w-4 h-4"
              />
              Save to server (copy HDHomeRun recordings here as H.264 MKV)
            </label>
          </div>
        </div>

        {/* Keep count */}
        <div className="flex items-center gap-3">
          <label className="text-sm text-gray-300 shrink-0" htmlFor="series-keep">Keep</label>
          <input
            id="series-keep"
            type="number"
            min={1}
            max={99}
            value={keepCount}
            onChange={(e) => setKeepCount(e.target.value)}
            className="w-16 bg-surface-700 border border-surface-600 rounded px-2 py-1.5 text-white text-sm"
          />
          <span className="text-sm text-gray-400">episodes</span>
        </div>

        {/* Priority */}
        <div>
          <p className={labelClass}>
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
              aria-label="Priority"
            />
            <span className="text-xs text-gray-500">High</span>
          </div>
        </div>
      </div>

      {error && <p className="text-red-400 text-sm mb-3">{error}</p>}

      <div className="flex gap-2 justify-end">
        <button
          onClick={onCancel}
          className="px-4 py-2 rounded text-sm bg-surface-700 hover:bg-surface-600 text-gray-300 transition-colors"
        >
          Cancel
        </button>
        <button
          onClick={save}
          disabled={saving}
          className="px-4 py-2 rounded text-sm font-medium bg-red-600 hover:bg-red-500 text-white disabled:opacity-50 transition-colors"
        >
          {saving ? 'Saving…' : submitLabel}
        </button>
      </div>
    </>
  );
}
