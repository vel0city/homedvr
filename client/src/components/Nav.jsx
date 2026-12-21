import { NavLink } from 'react-router-dom';

const links = [
  { to: '/live', label: 'Live TV' },
  { to: '/guide', label: 'Guide' },
  { to: '/recordings', label: 'Recordings' },
];

export default function Nav() {
  return (
    <nav className="flex items-center gap-1 px-4 py-2 bg-surface-800 border-b border-surface-600 shrink-0">
      <span className="text-white font-bold tracking-wide mr-6 text-lg select-none">
        HomeDVR
      </span>
      {links.map(({ to, label }) => (
        <NavLink
          key={to}
          to={to}
          className={({ isActive }) =>
            `px-4 py-1.5 rounded text-sm font-medium transition-colors ${
              isActive
                ? 'bg-blue-600 text-white'
                : 'text-gray-400 hover:text-white hover:bg-surface-700'
            }`
          }
        >
          {label}
        </NavLink>
      ))}
    </nav>
  );
}
