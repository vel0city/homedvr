import { useEffect, useState } from 'react';
import { api } from '../api.js';

function formatTime(ts) {
  if (!ts) return '';
  return new Date(ts * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export default function ChannelSidebar({ selected, onSelect }) {
  const [channels, setChannels] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.getChannels()
      .then(setChannels)
      .catch(console.error)
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-20 text-gray-500 text-sm">
        Loading channels...
      </div>
    );
  }

  return (
    <div className="flex flex-col overflow-y-auto h-full">
      {channels.map((ch) => (
        <ChannelRow
          key={ch.guide_number}
          channel={ch}
          isSelected={selected === ch.guide_number}
          onSelect={onSelect}
        />
      ))}
      {channels.length === 0 && (
        <p className="text-center text-gray-500 text-sm py-8">
          No channels found.{' '}
          <button
            className="text-blue-400 underline"
            onClick={() => api.syncChannels().then(() => window.location.reload())}
          >
            Sync from device
          </button>
        </p>
      )}
    </div>
  );
}

function ChannelRow({ channel, isSelected, onSelect }) {
  const [current, setCurrent] = useState(null);

  useEffect(() => {
    api.getChannel(channel.guide_number)
      .then((data) => setCurrent(data.current_program || null))
      .catch(() => {});
  }, [channel.guide_number]);

  return (
    <button
      onClick={() => onSelect(channel.guide_number)}
      className={`flex items-start gap-2 px-3 py-2 text-left border-b border-surface-700 hover:bg-surface-700 transition-colors ${
        isSelected ? 'bg-surface-700 border-l-2 border-l-blue-500' : ''
      }`}
    >
      <span className="text-xs text-gray-400 w-9 shrink-0 pt-0.5 font-mono">
        {channel.guide_number}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-white leading-tight truncate">
          {channel.guide_name}
          {channel.hd ? (
            <span className="ml-1 text-[10px] font-normal bg-blue-800 text-blue-200 px-1 rounded">
              HD
            </span>
          ) : null}
        </p>
        {current && (
          <p className="text-xs text-gray-400 truncate leading-tight mt-0.5">
            {current.title}
            {current.end_time && (
              <span className="text-gray-600 ml-1">until {formatTime(current.end_time)}</span>
            )}
          </p>
        )}
      </div>
    </button>
  );
}
