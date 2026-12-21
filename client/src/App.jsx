import { Routes, Route, Navigate } from 'react-router-dom';
import Nav from './components/Nav.jsx';
import LiveTV from './pages/LiveTV.jsx';
import Guide from './pages/Guide.jsx';
import Recordings from './pages/Recordings.jsx';

export default function App() {
  return (
    <div className="flex flex-col h-full">
      <Nav />
      <div className="flex-1 overflow-hidden">
        <Routes>
          <Route path="/" element={<Navigate to="/live" replace />} />
          <Route path="/live" element={<LiveTV />} />
          <Route path="/live/:guideNumber" element={<LiveTV />} />
          <Route path="/guide" element={<Guide />} />
          <Route path="/recordings" element={<Recordings />} />
        </Routes>
      </div>
    </div>
  );
}
