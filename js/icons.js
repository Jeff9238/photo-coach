// Small line icons for the coaching banner. One per kind of movement.

const svg = (body) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

const arrow = (deg) => svg(`<g transform="rotate(${deg} 12 12)"><path d="M12 20V5M6 11l6-6 6 6"/></g>`);
const chevrons = (deg) => svg(`<g transform="rotate(${deg} 12 12)"><path d="M6 12l6-6 6 6M6 19l6-6 6 6"/></g>`);
const phone = (dir) =>
  svg(`<rect x="4" y="3" width="9" height="18" rx="2"/><g transform="rotate(${dir === 'down' ? 180 : 0} 18.5 12)"><path d="M18.5 17V7M15.5 10l3-3 3 3"/></g>`);

const CUES = {
  back: chevrons(180),      // step back, away from her
  forward: chevrons(0),     // step closer
  lower: phone('down'),     // move the phone down
  raise: phone('up'),       // move the phone up
  up: arrow(0),             // tilt the view up
  down: arrow(180),
  left: arrow(-90),
  right: arrow(90),
  level: svg('<path d="M3 12h4M17 12h4"/><path d="M7 15l10-6"/>'),
  tilt: svg('<path d="M20 12a8 8 0 1 1-3-6.2"/><path d="M20 4v5h-5"/>'),
  zoom: svg('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2M11 8.5v5M8.5 11h5"/>'),
  light: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>'),
  pose: svg('<path d="M4 5h16v11H10l-5 4v-4H4z"/>'),
  ok: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  search: svg('<path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4"/><circle cx="12" cy="12" r="2.2"/>'),
};

export const cueSvg = (cue) => CUES[cue] || CUES.pose;
