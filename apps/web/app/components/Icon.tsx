/** One stroke icon set (1.5 px, 20-unit grid), inline SVG — no icon font, no request. Decorative unless labelled. */
const PATHS = {
  home: <><path d="M3.5 9.2 10 4l6.5 5.2" /><path d="M5.2 8v7.6a.9.9 0 0 0 .9.9h7.8a.9.9 0 0 0 .9-.9V8" /><path d="M8.3 16.5v-4.1h3.4v4.1" /></>,
  inbox: <><path d="M3 12.5h4l1.2 2h3.6l1.2-2h4" /><path d="M3 12.5 5 5.5h10l2 7V15a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 15z" /></>,
  doc: <><path d="M6 3h6l3 3v11H6z" /><path d="M12 3v3h3M8.5 10h4M8.5 13h4" /></>,
  box: <><rect x="3" y="4" width="14" height="4" rx="1" /><path d="M4.5 8v7.5a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V8M8.5 11h3" /></>,
  grid: <><rect x="3" y="4" width="14" height="12" rx="1.5" /><path d="M3 8h14M3 12h14M8 4v12" /></>,
  bars: <path d="M4.5 16v-5M8.5 16V6M12.5 16v-3.5M16 16V4" />,
  sliders: <><path d="M3.5 6.5h8M15.5 6.5h1M3.5 13.5h2M9.5 13.5h7" /><circle cx="13.5" cy="6.5" r="1.8" /><circle cx="7.5" cy="13.5" r="1.8" /></>,
  search: <><circle cx="9" cy="9" r="5.2" /><path d="m13 13 3.8 3.8" /></>,
  shield: <><path d="M10 2.8 16 5.2v4.6c0 3.6-2.6 6.2-6 7.3-3.4-1.1-6-3.7-6-7.3V5.2z" /><path d="M10 6.8v3.8" /><circle cx="10" cy="13.1" r=".6" fill="currentColor" /></>,
  check: <path d="m4.8 10.4 3.4 3.4L15.2 6.6" />,
  x: <path d="m6 6 8 8M14 6l-8 8" />,
  down: <path d="m6 8 4 4 4-4" />,
  up: <path d="m6 12 4-4 4 4" />,
  left: <path d="m12 5-5 5 5 5" />,
  right: <path d="m8 5 5 5-5 5" />,
  receipt: <><path d="M5 2.8h10v14.4l-2-1.3-1.5 1.3-1.5-1.3-1.5 1.3-1.5-1.3-2 1.3z" /><path d="M7.8 7h4.4M7.8 10h4.4" /></>,
  mail: <><rect x="3" y="5" width="14" height="10.5" rx="1.6" /><path d="m3.6 6.2 6.4 4.9 6.4-4.9" /></>,
  refresh: <><path d="M15.8 10.5A5.9 5.9 0 1 1 14 5.6" /><path d="M15.2 3v3.2H12" /></>,
  restore: <><path d="M4.2 10.5A5.9 5.9 0 1 0 6 5.6" /><path d="M4.8 3v3.2H8" /></>,
  lock: <><rect x="5" y="9" width="10" height="8" rx="1.6" /><path d="M7 9V7a3 3 0 0 1 6 0v2" /></>,
  send: <><path d="M3.5 9.8 16.5 4l-5 12.6-2.4-5.2z" /><path d="m9.1 11.4 7.4-7.4" /></>,
  sun: <><circle cx="10" cy="10" r="3.2" /><path d="M10 2.8v1.7M10 15.5v1.7M2.8 10h1.7M15.5 10h1.7M4.9 4.9l1.2 1.2M13.9 13.9l1.2 1.2M4.9 15.1l1.2-1.2M13.9 6.1l1.2-1.2" /></>,
  moon: <path d="M15.6 12.4A6.2 6.2 0 0 1 7.6 4.4a6.2 6.2 0 1 0 8 8z" />,
  auto: <><rect x="3" y="4.5" width="14" height="9.5" rx="1.5" /><path d="M7.5 16.5h5" /></>,
  panel: <><rect x="3" y="4" width="14" height="12" rx="2" /><path d="M8 4v12" /></>,
  signout: <><path d="M8 4H5.5A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8" /><path d="M12 6.5 15.5 10 12 13.5M15.5 10H8" /></>,
  clock: <><circle cx="10" cy="10" r="6.5" /><path d="M10 6.5V10l2.5 1.5" /></>,
  alert: <><path d="M10 3.5 17 16H3z" /><path d="M10 8.5v3.2" /><circle cx="10" cy="13.9" r=".6" fill="currentColor" /></>,
  sheet: <><path d="M6 3h6l3 3v11H6z" /><path d="M12 3v3h3M8 9.5h5M8 12.5h5M10.5 9.5v5" /></>,
  eyeoff: <><path d="M3 3l14 14M8.2 5.3A7.6 7.6 0 0 1 10 5c4.2 0 6.8 4.2 7 5a9.4 9.4 0 0 1-2.2 2.8M5.4 6.9C3.9 8 3.1 9.4 3 10c.2.8 2.8 5 7 5 1 0 1.9-.2 2.7-.6" /></>,
  layers: <><path d="m10 3 7 3.8-7 3.8-7-3.8z" /><path d="m3 10.2 7 3.8 7-3.8M3 13.6l7 3.8 7-3.8" /></>,
  users: <><circle cx="8" cy="7" r="2.8" /><path d="M3.2 16.2c.5-2.7 2.4-4.3 4.8-4.3s4.3 1.6 4.8 4.3" /><path d="M12.6 4.5a2.6 2.6 0 0 1 0 5M14.4 11.9c1.4.5 2.3 1.9 2.6 4.3" /></>,
  enter: <path d="M15.5 5v5.5a1.5 1.5 0 0 1-1.5 1.5H5.5M8.5 9 5.5 12l3 3" />,
  team: <><circle cx="7.5" cy="6.8" r="2.7" /><path d="M2.8 16.2c.5-2.7 2.3-4.3 4.7-4.3 1.3 0 2.4.4 3.2 1.2" /><path d="m12.4 14.3 1.7 1.7 3.3-3.5" /></>,
  pulse: <path d="M2.8 10.4h3.3l1.9-4.8 3.4 9.2 2.1-5.6h3.7" />,
  bell: <><path d="M5.4 13.6V9.3a4.6 4.6 0 0 1 9.2 0v4.3l1.4 1.7H4z" /><path d="M8.3 16.9a1.9 1.9 0 0 0 3.4 0" /></>,
  plus: <path d="M10 4.5v11M4.5 10h11" />,
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16, label, className }: { name: IconName; size?: number; label?: string; className?: string }) {
  return (
    <svg
      className={`i${className ? ` ${className}` : ""}`}
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={label ? undefined : true}
      role={label ? "img" : undefined}
      aria-label={label}
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}

/** The product mark (teal tile, three reading lines and a dot) — the demo's logo. */
export function Logo({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden focusable="false" className="logo">
      <rect width="32" height="32" rx="7" fill="#0e6f5c" />
      <path d="M8 11.5h16M8 16h10M8 20.5h6" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="22.5" cy="20.5" r="2.6" fill="#fff" />
    </svg>
  );
}
