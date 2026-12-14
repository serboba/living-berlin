// Info card for the current selection, with follow-cam toggle.
import { h, setText } from './dom.ts';
import { icon } from './icons.ts';
import type { Basis, Selection } from '../core/types.ts';
import './polish.css';
import { photoFigure } from './card-photo.ts';

/** Field values that are web addresses become links (short label: the host), everything else stays text. */
function setValue(dd: Element, v: string): void {
  const url = /^https?:\/\/\S+$/i.test(v.trim()) ? v.trim() : null;
  const a = dd.firstElementChild as HTMLAnchorElement | null;
  if (!url) { if (a || dd.textContent !== v) dd.textContent = v; return; }
  if (a?.getAttribute('href') === url) return;
  let label = url;
  try { const u = new URL(url); label = decodeURIComponent(u.hostname.replace(/^www\./, '') + (u.pathname.length > 1 ? u.pathname : '')); } catch { /* keep raw */ }
  // the full label; CSS ellipsizes it on one line (a JS "…" wrapped onto a line of its own)
  dd.replaceChildren(h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', class: 'lb-card-link', title: url, text: label }));
}
/** Provenance chip labels (see Selection.basis). */
export const BASIS: Record<Basis, { label: string; hint: string }> = {
  observed: { label: 'Observed', hint: 'Measured or reported by the source (GPS, ADS-B, a sensor or a dock count)' },
  estimated: { label: 'Estimated', hint: 'Computed from other data, e.g. the timetable plus live delays' },
  scheduled: { label: 'Scheduled', hint: 'From a plan or listing, not confirmed live' },
  simulated: { label: 'Simulated', hint: 'Made up to look plausible; not real positions' },
};
const age = (ms: number) => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 5 ? 'just now' : s < 90 ? `${s} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 86400 * 2 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
};
/** "Estimated · 12 s ago", or '' when the selection says nothing about its basis. */
function provText(sel: Selection): string {
  const b = sel.basis ? BASIS[sel.basis] : null;
  if (!b) return '';
  const t = sel.asOf;
  return t != null && Number.isFinite(t) && t > 0 && t < Date.now() + 60_000 ? `${b.label} · ${age(t)}` : b.label;
}

/** Long prose ("About" paragraphs) reads left-aligned; short values stay right-aligned in the table. */
const LONG = 90;
function setField(dd: Element, v: string): void {
  setValue(dd, v);
  dd.classList.toggle('is-long', v.length > LONG && !/^https?:\/\//i.test(v.trim()));
}
const fieldNodes = (rows: [string, string][]) => rows.flatMap(([k, v]) => { const dd = h('dd'); setField(dd, v); return [h('dt', { text: k }), dd]; });

export function createCard(opts: { onClose: () => void; onFollow: (on: boolean) => void }) {
  const kind = h('span', { class: 'lb-card-kind' });
  const title = h('h2', { class: 'lb-card-title', id: 'lb-card-title', 'aria-live': 'polite' });
  const subtitle = h('p', { class: 'lb-card-sub' });
  const fields = h('dl', { class: 'lb-card-fields' });
  const followLabel = h('span', { text: 'Follow' });
  const followBtn = h('button', { class: 'lb-btn lb-btn--primary', type: 'button', 'aria-pressed': 'false', title: 'Keep the camera on this' }, icon('follow'), followLabel);
  const closeBtn = h('button', { class: 'lb-iconbtn lb-card-close', type: 'button', 'aria-label': 'Close details (Esc)' }, icon('close'));
  const prov = h('p', { class: 'lb-card-prov', hidden: true });
  const syncProv = (s: Selection) => {
    const text = provText(s);
    setText(prov, text);
    prov.hidden = !text;
    prov.dataset.basis = s.basis ?? '';
    const hint = s.basis ? BASIS[s.basis].hint : '';
    if (prov.title !== hint) prov.title = hint;
  };
  const photo = h('div', { class: 'lb-card-photo-slot' });
  const syncPhoto = (s: Selection) => {
    const p = s.photo;
    if (!p) { photo.replaceChildren(); delete photo.dataset.src; return; }
    if (photo.dataset.src === p.url && photo.firstChild) return;
    photo.dataset.src = p.url;
    photo.replaceChildren(photoFigure(p));
  };
  const gone = h('p', { class: 'lb-card-gone', hidden: true, text: 'No longer on the map: this trip has ended or the data was refreshed.' });
  // extra footer buttons (Selection.actions); `pressed` is re-read on refresh
  const actions = h('span', { class: 'lb-card-actions' });
  const syncActions = (s: Selection, rebuild: boolean) => {
    const list = s.actions ?? [];
    if (rebuild || actions.children.length !== list.length) {
      actions.replaceChildren(...list.map((a) => h('button', { class: 'lb-btn', type: 'button', onclick: () => { a.run(); syncActions(s, false); } }, h('span', { text: a.label }))));
    }
    list.forEach((a, i) => {
      const b = actions.children[i] as HTMLElement;
      if (a.pressed === undefined) b.removeAttribute('aria-pressed'); else b.setAttribute('aria-pressed', String(a.pressed));
      b.classList.toggle('is-on', !!a.pressed);
    });
  };
  const foot = h('footer', { class: 'lb-card-foot' }, actions, followBtn);
  const el = h('aside', { class: 'lb-card lb-glass', role: 'region', 'aria-labelledby': 'lb-card-title', hidden: true },
    h('div', { class: 'lb-card-accent' }),
    photo,
    h('header', { class: 'lb-card-head' }, h('div', { class: 'lb-card-heading' }, kind, title, subtitle), closeBtn),
    fields,
    prov,
    gone,
    foot,
  );
  /** Hide the footer band when it has no buttons. */
  const syncFoot = () => {
    const empty = followBtn.hidden && actions.children.length === 0;
    foot.hidden = empty;
    el.classList.toggle('is-nofoot', empty);
  };

  let sel: Selection | null = null;
  let following = false;
  let hideTimer = 0;
  closeBtn.addEventListener('click', opts.onClose);
  followBtn.addEventListener('click', () => opts.onFollow(!following));

  const KIND: Record<Selection['kind'], string> = { vehicle: 'Vehicle', bikeStation: 'Bike station', other: 'Details' };

  return {
    el,
    get selection() { return sel; },
    show(next: Selection | null) {
      clearTimeout(hideTimer);
      if (!next) {
        if (!sel) return;
        sel = null;
        el.classList.remove('is-in');
        hideTimer = window.setTimeout(() => { el.hidden = true; }, 260);
        return;
      }
      const swapping = !!sel && sel.key !== next.key;
      sel = next;
      el.style.setProperty('--accent-sel', next.color);
      setText(kind, next.kindLabel ?? KIND[next.kind] ?? 'Details');
      setText(title, next.title);
      setText(subtitle, next.subtitle ?? '');
      subtitle.hidden = !next.subtitle;
      fields.replaceChildren(...fieldNodes(next.fields));
      syncPhoto(next);
      syncProv(next);
      syncActions(next, true);
      gone.hidden = true;
      followBtn.disabled = false;
      // stations, museums, markets… don't move: no Follow button (it also crowded the footer actions)
      followBtn.hidden = !(next.followable ?? next.kind === 'vehicle');
      syncFoot();
      el.hidden = false;
      if (swapping) { el.classList.remove('is-swap'); void el.offsetWidth; el.classList.add('is-swap'); }
      requestAnimationFrame(() => el.classList.add('is-in'));
    },
    setFollowing(on: boolean) {
      following = on;
      followBtn.setAttribute('aria-pressed', String(on));
      followBtn.classList.toggle('is-on', on);
      setText(followLabel, on ? 'Following' : 'Follow');
      el.classList.toggle('is-following', on);
    },
    /** Re-read the selection's getters (title, subtitle, fields change as data arrives) without re-animating. */
    refresh() {
      if (!sel) return;
      setText(title, sel.title);
      const sub = sel.subtitle ?? '';
      setText(subtitle, sub);
      subtitle.hidden = !sub;
      const rows = sel.fields;
      if (fields.children.length === rows.length * 2) {
        rows.forEach(([k, v], i) => { setText(fields.children[i * 2], k); setField(fields.children[i * 2 + 1], v); });
      } else {
        fields.replaceChildren(...fieldNodes(rows));
      }
      syncProv(sel);
      syncActions(sel, false);
      syncFoot();
    },
    markGone() {
      gone.hidden = false;
      followBtn.disabled = true;
    },
  };
}
