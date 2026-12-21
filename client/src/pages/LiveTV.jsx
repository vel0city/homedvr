import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import Player from '../components/Player.jsx';
import ChannelSidebar from '../components/ChannelSidebar.jsx';
import { api } from '../api.js';

export default function LiveTV() {
  const { guideNumber } = useParams();
  const navigate = useNavigate();
  const [currentProgram, setCurrentProgram] = useState(null);

  useEffect(() => {
    if (!guideNumber) return;
    api.getChannel(guideNumber)
      .then((ch) => setCurrentProgram(ch.current_program || null))
      .catch(() => {});
  }, [guideNumber]);

  function selectChannel(gn) {
    navigate(`/live/${gn}`);
  }

  return (
    <div className="flex h-full overflow-hidden">
      {/* Sidebar */}
      <div className="w-64 shrink-0 bg-surface-800 border-r border-surface-600 overflow-y-auto">
        <ChannelSidebar selected={guideNumber} onSelect={selectChannel} />
      </div>

      {/* Main content */}
      <div className="flex-1 flex flex-col overflow-hidden">
        <div className="flex-1 bg-black flex items-start justify-center overflow-y-auto">
          <div className="w-full max-w-5xl pt-4 px-4">
            <Player guideNumber={guideNumber} title={currentProgram?.title} />
            {currentProgram && (
              <div className="mt-4 p-4 bg-surface-800 rounded-lg">
                <h2 className="text-white font-semibold text-lg">{currentProgram.title}</h2>
                {currentProgram.subtitle && (
                  <p className="text-gray-400 text-sm mt-0.5">{currentProgram.subtitle}</p>
                )}
                {currentProgram.description && (
                  <p className="text-gray-400 text-sm mt-2 leading-relaxed">{currentProgram.description}</p>
                )}
                <div className="flex flex-wrap gap-3 mt-3 text-xs text-gray-500">
                  {currentProgram.season && currentProgram.episode && (
                    <span>
                      S{String(currentProgram.season).padStart(2, '0')}
                      E{String(currentProgram.episode).padStart(2, '0')}
                    </span>
                  )}
                  {currentProgram.category && <span>{currentProgram.category}</span>}
                  {currentProgram.is_new ? (
                    <span className="text-green-400">New</span>
                  ) : null}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
