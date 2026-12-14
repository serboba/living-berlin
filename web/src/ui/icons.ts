// Hand-drawn 24×24 line icons (static markup only; never built from feed data).
const P: Record<string, string> = {
  // weather
  'sun': '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7"/>',
  'moon': '<path d="M19.6 14.6A8 8 0 0 1 9.4 4.4a8 8 0 1 0 10.2 10.2z"/>',
  'cloud': '<path d="M7 18.5h10.2a4 4 0 0 0 .5-7.97A5.6 5.6 0 0 0 6.9 9.4 4.6 4.6 0 0 0 7 18.5z"/>',
  'partly-day': '<path d="M8.4 3.6v1.6M3.3 8.7h1.6M4.8 5.1l1.1 1.1M12 5.1l-1.1 1.1"/><path d="M5.9 11.3A3.4 3.4 0 1 1 11.6 8"/><path d="M9 19.5h8.6a3.4 3.4 0 0 0 .4-6.78 4.8 4.8 0 0 0-9.2-1.06A3.9 3.9 0 0 0 9 19.5z"/>',
  'partly-night': '<path d="M10.8 5.2A4.6 4.6 0 0 1 4.2 10.4 4.7 4.7 0 0 0 7.4 12"/><path d="M9 19.5h8.6a3.4 3.4 0 0 0 .4-6.78 4.8 4.8 0 0 0-9.2-1.06A3.9 3.9 0 0 0 9 19.5z"/>',
  'fog': '<path d="M7 13.5h10.2a4 4 0 0 0 .5-7.97A5.6 5.6 0 0 0 6.9 4.4"/><path d="M3.5 16.5h13M6.5 19.5h13M4 13.5h3"/>',
  'wind': '<path d="M3 9h11.5a2.5 2.5 0 1 0-2.5-2.5M3 13h15.5a2.5 2.5 0 1 1-2.5 2.5M3 17h7"/>',
  'rain': '<path d="M7 14.5h10.2a4 4 0 0 0 .5-7.97A5.6 5.6 0 0 0 6.9 5.4 4.6 4.6 0 0 0 7 14.5z"/><path d="M8.5 17.2l-1 2.6M12.5 17.2l-1 2.6M16.5 17.2l-1 2.6"/>',
  'sleet': '<path d="M7 14.5h10.2a4 4 0 0 0 .5-7.97A5.6 5.6 0 0 0 6.9 5.4 4.6 4.6 0 0 0 7 14.5z"/><path d="M8.5 17.2l-1 2.6M15.5 17.2l-1 2.6"/><circle cx="12" cy="18.6" r=".6" fill="currentColor"/>',
  'snow': '<path d="M7 14.5h10.2a4 4 0 0 0 .5-7.97A5.6 5.6 0 0 0 6.9 5.4 4.6 4.6 0 0 0 7 14.5z"/><path d="M8 18.5h.01M12 17.4h.01M16 18.5h.01M10 20.8h.01M14 20.8h.01" stroke-width="2.4"/>',
  'hail': '<path d="M7 14.5h10.2a4 4 0 0 0 .5-7.97A5.6 5.6 0 0 0 6.9 5.4 4.6 4.6 0 0 0 7 14.5z"/><circle cx="8.5" cy="18.5" r="1"/><circle cx="12.5" cy="19.8" r="1"/><circle cx="16" cy="18" r="1"/>',
  'thunder': '<path d="M7 14.5h1.5M15.5 14.5h1.7a4 4 0 0 0 .5-7.97A5.6 5.6 0 0 0 6.9 5.4 4.6 4.6 0 0 0 7 14.5"/><path d="M12.6 11.5l-2.4 4.2h3l-2.2 4.3"/>',
  // ui
  'play': '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none"/>',
  'pause': '<path d="M8 5.5h2.6v13H8zM13.4 5.5H16v13h-2.6z" fill="currentColor" stroke="none"/>',
  'plus': '<path d="M12 5v14M5 12h14"/>',
  'minus': '<path d="M5 12h14"/>',
  'close': '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  'chevron': '<path d="M8 10l4 4 4-4"/>',
  'orbit': '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.8 3.8v3.6h-3.6"/><circle cx="12" cy="12" r="2" fill="currentColor"/>',
  'follow': '<circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="2" fill="currentColor"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3"/>',
  'cube': '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>',
  'square': '<rect x="4.5" y="4.5" width="15" height="15" rx="1.5"/><path d="M4.5 12h15M12 4.5v15" opacity=".45"/>',
  'views': '<path d="M3.5 8.5V6a2 2 0 0 1 2-2h2.5M16 4h2.5a2 2 0 0 1 2 2v2.5M20.5 15.5V18a2 2 0 0 1-2 2H16M8 20H5.5a2 2 0 0 1-2-2v-2.5"/><circle cx="12" cy="12" r="3"/>',
  'layers': '<path d="M12 3.5l8.5 4.5L12 12.5 3.5 8z"/><path d="M3.5 12L12 16.5 20.5 12M3.5 16L12 20.5 20.5 16"/>',
  'info': '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.6v.01" stroke-width="2"/>',
  'pin': '<path d="M9 3.5h6l-1 5.5 3.5 3.5v1.5h-11V12.5L10 9z"/><path d="M12 14v6.5"/>',
  'g-move': '<rect x="6" y="3.5" width="12" height="13" rx="3"/><path d="M6 11h12M9 16.5l-2 4M15 16.5l2 4M9.5 7h5"/><circle cx="9" cy="13.8" r=".6" fill="currentColor"/><circle cx="15" cy="13.8" r=".6" fill="currentColor"/>',
  'g-city': '<path d="M3.5 20.5h17M5.5 20.5V9.5l5-3v14M10.5 20.5V4l6 3.5v13M16.5 11.5l3 1.5v7.5"/><path d="M7.5 12h1M7.5 15h1M13 9h1.5M13 12h1.5M13 15h1.5"/>',
  'g-nature': '<path d="M12 20.5V11"/><path d="M12 14c-4.5 0-7-3-7-7.5 4.5 0 7 2.5 7 7.5zM12 11.5c0-4 2.3-6.5 7-6.5 0 4.2-2.5 6.5-7 6.5z"/>',
  'g-sky': '<path d="M7 18.5h10.2a4 4 0 0 0 .5-7.97A5.6 5.6 0 0 0 6.9 9.4 4.6 4.6 0 0 0 7 18.5z"/><path d="M15 3.5l1 2 2 .3-1.5 1.4.4 2-1.9-1-1.9 1 .4-2L12 5.8l2-.3z"/>',
  // focus views + rail
  'all': '<rect x="4" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6"/>',
  'bus': '<rect x="5" y="3.5" width="14" height="15" rx="3"/><path d="M5 12h14M8 3.5v0M7.5 18.5v2M16.5 18.5v2M8.5 7h7"/><circle cx="8.5" cy="15.2" r=".9" fill="currentColor"/><circle cx="15.5" cy="15.2" r=".9" fill="currentColor"/>',
  'tram': '<path d="M9 3.5h6M12 3.5v3"/><rect x="6" y="6.5" width="12" height="12" rx="3.2"/><path d="M6 13h12M9.5 9.5h5M8.5 18.5l-2 2.5M15.5 18.5l2 2.5"/><circle cx="9.2" cy="15.8" r=".8" fill="currentColor"/><circle cx="14.8" cy="15.8" r=".8" fill="currentColor"/>',
  'ubahn': '<rect x="3.5" y="3.5" width="17" height="17" rx="3.5"/><path d="M8.6 7.5v5.2a3.4 3.4 0 0 0 6.8 0V7.5" stroke-width="2.1"/>',
  'sbahn': '<circle cx="12" cy="12" r="8.7"/><path d="M14.9 8.6c-.6-.9-1.6-1.4-2.9-1.4-1.7 0-2.9.9-2.9 2.3 0 3.1 6.1 1.9 6.1 5.1 0 1.5-1.3 2.4-3.1 2.4-1.4 0-2.6-.6-3.2-1.6" stroke-width="2"/>',
  'bike': '<circle cx="6.2" cy="15.5" r="3.8"/><circle cx="17.8" cy="15.5" r="3.8"/><path d="M6.2 15.5l3.6-7h5.5l2.5 7M9.8 8.5l2.7 7h-6.3M14 6h2.6M8.2 6.5h3"/>',
  'more': '<circle cx="5.5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.6" fill="currentColor" stroke="none"/>',
  'help': '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.4a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.1-2.4 3.6M12 16.8v.01" stroke-width="1.8"/>',
  'north': '<path d="M12 3.5l5 15-5-3.4-5 3.4z"/>',
  'search': '<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5"/>',
  'back': '<path d="M14.5 6l-6 6 6 6"/>',
  'swap': '<path d="M8 4v15M4.5 7.5L8 4l3.5 3.5M16 20V5M12.5 16.5L16 20l3.5-3.5"/>',
  'locate': '<circle cx="12" cy="12" r="3.2" fill="currentColor"/><circle cx="12" cy="12" r="7"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5"/>',
  'tour': '<path d="M5 20.5V4"/><path d="M5 4.5h11l-2.2 3.5L16 11.5H5"/><circle cx="17.5" cy="18" r="2"/><path d="M5 18h3.5a2.5 2.5 0 0 0 0-5h-1" stroke-dasharray="2 2"/>',
  'keyboard': '<rect x="3" y="6.5" width="18" height="11" rx="2"/><path d="M6.5 10h.01M9.5 10h.01M12.5 10h.01M15.5 10h.01M17.5 10h.01M8 14h8" stroke-width="1.8"/>',
};

const tpl = document.createElement('template');

export function icon(name: string, cls = 'lb-ic'): SVGSVGElement {
  tpl.innerHTML = `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${P[name] ?? P.info}</svg>`;
  return tpl.content.firstElementChild!.cloneNode(true) as SVGSVGElement;
}

/** Bright Sky icon/condition → our icon name. */
export function weatherIcon(icon: string | null, condition: string | null): string {
  switch (icon) {
    case 'clear-day': return 'sun';
    case 'clear-night': return 'moon';
    case 'partly-cloudy-day': return 'partly-day';
    case 'partly-cloudy-night': return 'partly-night';
    case 'cloudy': return 'cloud';
    case 'fog': return 'fog';
    case 'wind': return 'wind';
    case 'rain': return 'rain';
    case 'sleet': return 'sleet';
    case 'snow': return 'snow';
    case 'hail': return 'hail';
    case 'thunderstorm': return 'thunder';
  }
  switch (condition) {
    case 'rain': return 'rain';
    case 'snow': return 'snow';
    case 'sleet': return 'sleet';
    case 'hail': return 'hail';
    case 'thunderstorm': return 'thunder';
    case 'fog': return 'fog';
  }
  return 'cloud';
}

export function weatherLabel(icon: string | null, condition: string | null): string {
  if (condition && condition !== 'dry') {
    return ({ rain: 'Rain', snow: 'Snow', sleet: 'Sleet', hail: 'Hail', thunderstorm: 'Thunderstorm', fog: 'Fog' } as Record<string, string>)[condition] ?? condition;
  }
  return ({
    'clear-day': 'Clear', 'clear-night': 'Clear', 'partly-cloudy-day': 'Partly cloudy', 'partly-cloudy-night': 'Partly cloudy',
    'cloudy': 'Overcast', 'fog': 'Fog', 'wind': 'Windy', 'rain': 'Rain', 'sleet': 'Sleet', 'snow': 'Snow', 'hail': 'Hail', 'thunderstorm': 'Thunderstorm',
  } as Record<string, string>)[icon ?? ''] ?? 'Dry';
}

export function compassPoint(deg: number | null): string {
  if (deg == null) return '';
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}
