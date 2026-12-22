import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';

const PX_PER_MIN = 4; // pixels per minute
const WINDOW_HOURS = 4;
const WINDOW_MINS = WINDOW_HOURS * 60;
const CHANNEL_LABEL_W = 80; // px

function snapToHalfHour(ts) {
  const d = new Date(ts * 1000);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() < 30 ? 0 : 30);
  return Math.floor(d.getTime() / 1000);
}

function formatTime(ts) {
  return new Date(ts * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function formatDuration(secs) {
  const m = Math.round(secs / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export default function GuideGrid({ onWatch, onSelect }) {
  const [channels, setChannels] = useState([]);
  const [guide, setGuide] = useState({});
  const [windowStart, setWindowStart] = useState(() => snapToHalfHour(Math.floor(Date.now() / 1000)));
  const [loading, setLoading] = useState(true);
  const headerRef = useRef(null);
  const bodyRef = useRef(null);

  const windowEnd = windowStart + WINDOW_MINS * 60;

  useEffect(() => {
    api.getChannels().then(setChannels).catch(console.error);
  }, []);

  useEffect(() => {
    if (channels.length === 0) return;
    setLoading(true);
    api
      .getGuide(windowStart, windowEnd)
      .then((data) => setGuide(data.channels || {}))
      .catch(console.error)
      .finally(() => setLoading(false));
  }, [windowStart, windowEnd, channels.length]);

  // Sync horizontal scroll between header and body
  function onBodyScroll(e) {
    if (headerRef.current) headerRef.current.scrollLeft = e.target.scrollLeft;
  }

  // Scroll to now on initial load
  useEffect(() => {
    if (!bodyRef.current) return;
    const nowTs = Math.floor(Date.now() / 1000);
    const offsetMins = (nowTs - windowStart) / 60;
    const scrollX = Math.max(0, offsetMins * PX_PER_MIN - 40);
    bodyRef.current.scrollLeft = scrollX;
    if (headerRef.current) headerRef.current.scrollLeft = scrollX;
  }, [windowStart]);

  const totalWidth = WINDOW_MINS * PX_PER_MIN;
  // The grid has a fixed width; on wide screens auto margins center it, and on
  // narrow ones the margins collapse to 0 and the body scrolls horizontally.
  const gridWidth = CHANNEL_LABEL_W + totalWidth;

  // Generate time tick marks every 30 mins
  const ticks = [];
  for (let m = 0; m < WINDOW_MINS; m += 30) {
    ticks.push(m);
  }

  const nowOffsetPx = (() => {
    const nowTs = Math.floor(Date.now() / 1000);
    const diff = (nowTs - windowStart) / 60;
    return diff * PX_PER_MIN;
  })();

  return (
    <div className="flex flex-col h-full select-none">
      {/* Toolbar */}
      <div className="bg-surface-800 border-b border-surface-600 shrink-0">
        <div className="flex items-center gap-2 px-3 py-2 mx-auto" style={{ maxWidth: gridWidth }}>
          <button
            onClick={() => setWindowStart((w) => w - WINDOW_MINS * 60)}
            className="px-2 py-1 rounded text-sm bg-surface-700 hover:bg-surface-600 text-gray-300"
          >
            Prev
          </button>
          <span className="text-sm text-gray-300 flex-1 text-center">
            {formatTime(windowStart)} – {formatTime(windowEnd)}
          </span>
          <button
            onClick={() => setWindowStart(snapToHalfHour(Math.floor(Date.now() / 1000)))}
            className="px-2 py-1 rounded text-sm bg-surface-700 hover:bg-surface-600 text-gray-300"
          >
            Now
          </button>
          <button
            onClick={() => setWindowStart((w) => w + WINDOW_MINS * 60)}
            className="px-2 py-1 rounded text-sm bg-surface-700 hover:bg-surface-600 text-gray-300"
          >
            Next
          </button>
          <button
            onClick={() => api.refreshGuide()}
            className="px-2 py-1 rounded text-sm bg-surface-700 hover:bg-surface-600 text-gray-400 text-xs"
            title="Refresh EPG"
          >
            Refresh
          </button>
        </div>
      </div>

      {/* Time header */}
      <div className="shrink-0 bg-surface-800 border-b border-surface-600 overflow-hidden" ref={headerRef}>
        <div className="flex mx-auto" style={{ width: gridWidth }}>
          <div style={{ width: CHANNEL_LABEL_W, minWidth: CHANNEL_LABEL_W }} className="shrink-0" />
          <div style={{ width: totalWidth, minWidth: totalWidth }} className="relative h-7">
            {ticks.map((m) => (
              <div
                key={m}
                className="absolute top-0 h-full flex items-center"
                style={{ left: m * PX_PER_MIN }}
              >
                <span className="text-xs text-gray-400 pl-1 whitespace-nowrap">
                  {formatTime(windowStart + m * 60)}
                </span>
                <div className="absolute left-0 top-0 h-full w-px bg-surface-600" />
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Guide body */}
      <div
        className="flex-1 overflow-auto"
        ref={bodyRef}
        onScroll={onBodyScroll}
      >
        {loading ? (
          <div className="flex items-center justify-center h-32 text-gray-500 text-sm">
            Loading guide...
          </div>
        ) : (
          <div className="mx-auto" style={{ width: gridWidth }}>
            {channels.map((ch) => (
              <GuideRow
                key={ch.guide_number}
                channel={ch}
                programs={guide[ch.guide_number] || []}
                windowStart={windowStart}
                windowEnd={windowEnd}
                onWatch={onWatch}
                onSelect={onSelect}
                nowOffsetPx={nowOffsetPx}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function GuideRow({ channel, programs, windowStart, windowEnd, onWatch, onSelect, nowOffsetPx }) {
  return (
    <div className="flex border-b border-surface-700" style={{ height: 52 }}>
      {/* Channel label */}
      <div
        className="shrink-0 flex flex-col justify-center px-2 bg-surface-800 border-r border-surface-600 cursor-pointer hover:bg-surface-700"
        style={{ width: CHANNEL_LABEL_W, minWidth: CHANNEL_LABEL_W }}
        onClick={() => onWatch(channel.guide_number)}
      >
        <span className="text-xs font-mono text-gray-400 leading-none">{channel.guide_number}</span>
        <span className="text-xs font-semibold text-white truncate leading-tight mt-0.5">
          {channel.guide_name}
        </span>
      </div>

      {/* Program slots */}
      <div
        className="relative flex-1 overflow-visible"
        style={{ width: WINDOW_MINS * PX_PER_MIN, minWidth: WINDOW_MINS * PX_PER_MIN }}
      >
        {/* Now indicator */}
        {nowOffsetPx >= 0 && nowOffsetPx <= WINDOW_MINS * PX_PER_MIN && (
          <div
            className="absolute top-0 h-full w-0.5 bg-red-500 z-10 pointer-events-none"
            style={{ left: nowOffsetPx }}
          />
        )}

        {programs.map((prog) => {
          const progStart = Math.max(prog.start_time, windowStart);
          const progEnd = Math.min(prog.end_time, windowEnd);
          const left = ((progStart - windowStart) / 60) * PX_PER_MIN;
          const width = Math.max(2, ((progEnd - progStart) / 60) * PX_PER_MIN - 2);

          return (
            <ProgramBlock
              key={prog.id}
              program={prog}
              left={left}
              width={width}
              onSelect={() => onSelect(prog, channel)}
            />
          );
        })}
      </div>
    </div>
  );
}

function ProgramBlock({ program, left, width, onSelect }) {
  const [hover, setHover] = useState(false);
  const now = Math.floor(Date.now() / 1000);
  const isPast = program.end_time < now;
  const isNow  = program.start_time <= now && program.end_time > now;

  return (
    <div
      className={`absolute top-1 bottom-1 rounded overflow-hidden border flex flex-col justify-center cursor-pointer transition-colors ${
        isPast
          ? 'bg-surface-700 border-surface-600 opacity-50'
          : isNow
          ? 'bg-blue-900/60 border-blue-700 hover:bg-blue-800/70'
          : 'bg-surface-700 border-surface-600 hover:bg-surface-600'
      }`}
      style={{ left, width }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onClick={onSelect}
    >
      <div className="px-1.5 min-w-0">
        <p className="text-xs font-medium text-white truncate leading-tight">
          {program.title}
        </p>
        {width > 80 && program.subtitle && (
          <p className="text-[10px] text-gray-400 truncate leading-tight">{program.subtitle}</p>
        )}
      </div>

      {hover && <ProgramTooltip program={program} />}
    </div>
  );
}

function ProgramTooltip({ program }) {
  const duration = program.end_time - program.start_time;
  return (
    <div className="absolute z-20 bottom-full left-0 mb-1 w-64 bg-surface-800 border border-surface-600 rounded shadow-xl p-3 pointer-events-none">
      <p className="font-semibold text-white text-sm leading-tight">{program.title}</p>
      {program.subtitle && (
        <p className="text-xs text-gray-400 mt-0.5">{program.subtitle}</p>
      )}
      <p className="text-xs text-gray-500 mt-1">
        {new Date(program.start_time * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
        {' – '}
        {new Date(program.end_time * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
        {' · '}{formatDuration(duration)}
      </p>
      {program.description && (
        <p className="text-xs text-gray-400 mt-1 line-clamp-2">{program.description}</p>
      )}
      <p className="text-[10px] text-gray-600 mt-1.5 italic">Click for details & recording options</p>
    </div>
  );
}
