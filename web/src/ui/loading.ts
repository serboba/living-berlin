// Loading screen: a hand-drawn Berlin skyline that draws itself while the app boots.
// boot.ts shows it as early as possible; mountHud() adopts the existing element.
import { h } from './dom.ts';

// Landmarks, west → east, on a 1200×250 canvas with the ground at y=240. Static markup only.
const LANDMARKS: { name: string; d: string; detail?: string; rule?: 'evenodd' }[] = [
  {
    name: 'Reichstag',
    d: 'M52 240V166H92V180H128L170 157L212 180H248V166H288V240Z M136 172C136 140 150 126 170 126C190 126 204 140 204 172',
    detail: 'M142 188V236M156 188V236M170 188V236M184 188V236M198 188V236M148 168C150 146 158 134 170 130M192 168C190 146 182 134 170 130M170 126V170M140 154H200M137 165H203',
  },
  {
    name: 'Brandenburger Tor',
    d: 'M320 240V196H314V180H360L372 169H418L430 180H476V196H470V240Z M330 240V203H348V240Z M358 240V203H376V240Z M386 240V203H404V240Z M414 240V203H432V240Z M442 240V203H460V240Z M382 169V160L388 154L395 151L402 154L408 160V169',
    rule: 'evenodd',
    detail: 'M316 188H474M395 151V144',
  },
  {
    name: 'Berliner Dom',
    d: 'M520 240V190H528V162C528 150 540 142 540 136C540 142 552 150 552 162V190H575V152H572C572 128 588 112 596 110V98H598V84H602V98H604V110C612 112 628 128 628 152H625V190H648V162C648 150 660 142 660 136C660 142 672 150 672 162V190H680V240Z',
    detail: 'M578 152H622M588 240V206A12 12 0 0 1 612 206V240M534 212H546M654 212H666M598 88H602',
  },
  {
    name: 'Fernsehturm',
    d: 'M732 240L736.4 76A17.5 17.5 0 1 1 743.6 76L748 240Z M738.2 42H741.8V22H740.8V5H739.2V22H738.2Z M694 240L703 227L713 234L723 227L731 233V240Z M749 240V233L757 227L767 234L777 227L786 240Z',
    detail: 'M723 61H757M725.5 52H754.5',
  },
  {
    name: 'Rotes Rathaus',
    d: 'M800 240V192H806V186H852V112H848V104H892V112H888V186H934V192H940V240Z M862 104V96H878V104',
    detail: 'M869.5 96V80M862 152V138A8 8 0 0 1 878 138V152M820 206V224M838 206V224M902 206V224M920 206V224M806 196H934',
  },
  {
    name: 'Oberbaumbrücke',
    d: 'M960 240V212H1036V150H1034V140H1040V145H1045V140H1051V145H1056V140H1062V150H1060V212H1084V150H1082V140H1088V145H1093V140H1099V145H1104V140H1110V150H1108V212H1184V240Z M967 240Q980 220 993 240Z M999 240Q1012 220 1025 240Z M1031 240Q1044 220 1057 240Z M1063 240Q1072 214 1081 240Z M1087 240Q1100 220 1113 240Z M1119 240Q1132 220 1145 240Z M1151 240Q1164 220 1177 240Z',
    rule: 'evenodd',
    detail: 'M960 204H1036M1060 204H1084M1108 204H1184M1043 170V188M1053 170V188M1091 170V188M1101 170V188',
  },
];

/** Deterministic low city fabric behind the landmarks. */
function cityFabric(): string {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let x = 0;
  let d = 'M0 240';
  while (x < 1200) {
    const w = 14 + Math.round(rnd() * 26);
    const top = 240 - (12 + Math.round(rnd() * 30));
    d += `V${top}H${Math.min(1200, x + w)}`;
    x += w;
  }
  return d + 'V240Z';
}

export function buildSkyline(): SVGSVGElement {
  const parts: string[] = [`<path class="lb-sk-fabric" d="${cityFabric()}"/>`];
  LANDMARKS.forEach((l, i) => {
    parts.push(`<g class="lb-sk-mark" style="--i:${i}"><title>${l.name}</title><path class="lb-sk-shape" pathLength="1" d="${l.d}"${l.rule ? ` fill-rule="${l.rule}"` : ''}/>${l.detail ? `<path class="lb-sk-detail" pathLength="1" d="${l.detail}"/>` : ''}</g>`);
  });
  parts.push('<path class="lb-sk-ground" pathLength="1" d="M0 240.5H1200"/>');
  parts.push('<circle class="lb-sk-beacon" cx="740" cy="4.5" r="2.6"/>');
  const tpl = document.createElement('template');
  tpl.innerHTML = `<svg class="lb-skyline" viewBox="0 -4 1200 252" role="img" aria-label="Berlin skyline: Reichstag, Brandenburger Tor, Berliner Dom, Fernsehturm, Rotes Rathaus and Oberbaumbrücke">${parts.join('')}</svg>`;
  return tpl.content.firstElementChild as SVGSVGElement;
}

export interface Loader { el: HTMLElement; set(progress: number, label?: string): void; hide(): void }

export function wordmark(cls = 'lb-wordmark'): HTMLElement {
  return h('div', { class: cls }, h('span', { class: 'lb-wm-living', text: 'Living' }), h('span', { class: 'lb-wm-berlin', text: 'Berlin' }));
}

export function showLoader(): Loader {
  let el = document.getElementById('lb-loader') as HTMLElement | null;
  if (!el) {
    el = h('div', { id: 'lb-loader', class: 'lb-loader', role: 'progressbar', 'aria-label': 'Loading Living Berlin', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': 0 },
      h('div', { class: 'lb-loader-stage' },
        buildSkyline(),
        wordmark('lb-wordmark lb-wordmark--hero'),
        h('p', { class: 'lb-loader-tag', text: 'Trains, trams, buses, bikes and rain, live from open data' }),
        h('div', { class: 'lb-loader-bar' }, h('i')),
        h('div', { class: 'lb-loader-meta' }, h('span', { class: 'lb-loader-label', text: 'Starting up' }), h('span', { class: 'lb-loader-pct', text: '0%' })),
      ),
    );
    document.body.append(el);
  }
  const bar = el.querySelector<HTMLElement>('.lb-loader-bar i')!;
  const label = el.querySelector<HTMLElement>('.lb-loader-label')!;
  const pct = el.querySelector<HTMLElement>('.lb-loader-pct')!;
  let shown = 0;
  const loader: Loader = {
    el,
    set(progress, text) {
      // Never go backwards: several sources report progress independently.
      shown = Math.max(shown, Math.min(1, Math.max(0, progress)));
      bar.style.transform = `scaleX(${shown})`;
      pct.textContent = `${Math.round(shown * 100)}%`;
      el!.setAttribute('aria-valuenow', String(Math.round(shown * 100)));
      if (text) label.textContent = text;
    },
    hide() {
      if (el!.classList.contains('is-leaving')) return;
      loader.set(1);
      el!.classList.add('is-leaving');
      const done = () => el!.remove();
      el!.addEventListener('transitionend', (e) => { if (e.target === el) done(); });
      setTimeout(done, 1400);
    },
  };
  return loader;
}
