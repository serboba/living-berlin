// Rain radar timeline: scrubbable frames, observed vs forecast, play/pause.
import { h, hhmm, setText } from './dom.ts';
import { icon } from './icons.ts';
import type { RadarTimeline } from '../core/types.ts';

function rel(t: Date, now: number): string {
  const m = Math.round((t.getTime() - now) / 60000);
  if (Math.abs(m) < 3) return 'now';
  return m < 0 ? `${-m} min ago` : `in ${m} min`;
}

export function createTimeline(radar: RadarTimeline) {
  const play = h('button', { class: 'lb-tl-play', type: 'button', 'aria-label': 'Play radar animation', title: 'Play / pause (Space)' });
  const time = h('span', { class: 'lb-tl-time' });
  const sub = h('span', { class: 'lb-tl-sub' });
  const kind = h('span', { class: 'lb-tl-kind' });
  const ticks = h('div', { class: 'lb-tl-ticks' });
  const fc = h('div', { class: 'lb-tl-forecast' });
  const nowMark = h('div', { class: 'lb-tl-now' }, h('span', { text: 'Now' }));
  const fill = h('div', { class: 'lb-tl-fill' });
  const head = h('div', { class: 'lb-tl-head' });
  const track = h('div', { class: 'lb-tl-track', role: 'slider', tabindex: 0, 'aria-label': 'Radar time', 'aria-valuemin': 0 }, fc, fill, ticks, nowMark, head);
  const el = h('section', { class: 'lb-timeline lb-glass', 'aria-label': 'Rain radar timeline', hidden: true },
    play,
    h('div', { class: 'lb-tl-main' },
      h('div', { class: 'lb-tl-labels' }, h('span', { class: 'lb-tl-title', text: 'Rain radar' }), kind, h('span', { class: 'lb-tl-clock' }, time, sub)),
      track,
      h('div', { class: 'lb-tl-scale' }),
    ),
  );
  const scale = el.querySelector<HTMLElement>('.lb-tl-scale')!;

  let frameKey = '';
  const pos = (i: number, n: number) => (n <= 1 ? 0 : (i / (n - 1)) * 100);

  const render = () => {
    const frames = radar.frames();
    const n = frames.length;
    el.classList.toggle('is-empty', n === 0);
    const key = frames.map((f) => `${f.t.getTime()}${f.forecast ? 'f' : 'o'}`).join(',');
    if (key !== frameKey) {
      frameKey = key;
      ticks.replaceChildren(...frames.map((f, i) => {
        const tk = h('i', { class: f.forecast ? 'is-fc' : '' });
        tk.style.left = `${pos(i, n)}%`;
        if (f.t.getUTCMinutes() % 30 === 0) tk.classList.add('is-major');
        return tk;
      }));
      const firstFc = frames.findIndex((f) => f.forecast);
      const split = firstFc <= 0 ? (firstFc === 0 ? 0 : 100) : pos(firstFc - 0.5, n);
      fc.style.left = `${split}%`;
      nowMark.style.left = `${split}%`;
      nowMark.hidden = firstFc < 0;
      fc.hidden = firstFc < 0;
      track.setAttribute('aria-valuemax', String(Math.max(0, n - 1)));
      scale.replaceChildren(...(n ? [h('span', { text: hhmm(frames[0].t) }), h('span', { text: hhmm(frames[n - 1].t) })] : []));
    }
    const i = Math.min(radar.frameIndex(), n - 1);
    const p = pos(Math.max(0, i), n);
    head.style.left = `${p}%`;
    fill.style.width = `${p}%`;
    const f = frames[i];
    const playing = radar.playing();
    // Only swap the icon when the state flips: replacing it every frame can swallow taps on iOS.
    if (play.dataset.state !== String(playing)) { play.dataset.state = String(playing); play.replaceChildren(icon(playing ? 'pause' : 'play')); }
    play.setAttribute('aria-label', playing ? 'Pause radar animation' : 'Play radar animation');
    play.setAttribute('aria-pressed', String(playing));
    if (f) {
      setText(time, hhmm(f.t));
      setText(sub, rel(f.t, Date.now()));
      setText(kind, f.forecast ? 'Forecast' : 'Observed');
      kind.classList.toggle('is-fc', f.forecast);
      track.setAttribute('aria-valuenow', String(i));
      track.setAttribute('aria-valuetext', `${hhmm(f.t)}, ${f.forecast ? 'forecast' : 'observed'}`);
    }
  };

  play.addEventListener('click', () => radar.setPlaying(!radar.playing()));

  const frameAt = (clientX: number) => {
    const r = track.getBoundingClientRect();
    const n = radar.frames().length;
    return Math.round(Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * (n - 1));
  };
  let dragging = false;
  track.addEventListener('pointerdown', (e) => {
    dragging = true;
    track.setPointerCapture(e.pointerId);
    radar.setPlaying(false);
    el.classList.add('is-scrubbing');
    radar.setFrame(frameAt(e.clientX));
  });
  track.addEventListener('pointermove', (e) => { if (dragging) radar.setFrame(frameAt(e.clientX)); });
  const end = () => { dragging = false; el.classList.remove('is-scrubbing'); };
  track.addEventListener('pointerup', end);
  track.addEventListener('pointercancel', end);
  track.addEventListener('keydown', (e) => {
    const n = radar.frames().length;
    let i = radar.frameIndex();
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') i--;
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') i++;
    else if (e.key === 'Home') i = 0;
    else if (e.key === 'End') i = n - 1;
    else return;
    e.preventDefault();
    radar.setPlaying(false);
    radar.setFrame(Math.max(0, Math.min(n - 1, i)));
  });

  radar.onChange(render);
  render();
  return {
    el,
    render,
    setShown(v: boolean) { el.hidden = !v; },
    togglePlay() { radar.setPlaying(!radar.playing()); },
  };
}
