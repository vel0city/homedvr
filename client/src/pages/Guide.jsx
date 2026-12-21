import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import GuideGrid from '../components/GuideGrid.jsx';
import ProgramModal from '../components/ProgramModal.jsx';

export default function Guide() {
  const navigate = useNavigate();
  const [selected, setSelected] = useState(null); // { program, channel }
  const [toast, setToast] = useState(null);

  function handleWatch(guideNumber) {
    navigate(`/live/${guideNumber}`);
  }

  function handleSelect(program, channel) {
    setSelected({ program, channel });
  }

  function handleTune() {
    if (selected) navigate(`/live/${selected.channel.guide_number}`);
  }

  function handleScheduled(msg) {
    showToast(msg || 'Scheduled');
  }

  function showToast(msg) {
    setToast(msg);
    setTimeout(() => setToast(null), 3000);
  }

  return (
    <div className="h-full flex flex-col">
      <GuideGrid onWatch={handleWatch} onSelect={handleSelect} />

      {selected && (
        <ProgramModal
          program={selected.program}
          channel={selected.channel}
          onClose={() => setSelected(null)}
          onTune={handleTune}
          onScheduled={handleScheduled}
        />
      )}

      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-green-700 text-white px-4 py-2 rounded shadow-lg text-sm z-50">
          {toast}
        </div>
      )}
    </div>
  );
}
