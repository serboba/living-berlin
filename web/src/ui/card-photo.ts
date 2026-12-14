// Photo at the top of the info card (Selection.photo): a fixed-ratio frame so the card never jumps while the image
// loads, lazy/async decoding, and the attribution its licence requires right under it ("Photo: <author>, <licence>
// via Wikimedia Commons", linking the file page and the licence). A failed image removes the frame, credit included.
import { h } from './dom.ts';
import type { CardPhoto } from '../core/types.ts';
import './card-photo.css';

const link = (href: string, text: string, title?: string) =>
  h('a', { href, target: '_blank', rel: 'noopener noreferrer', class: 'lb-card-photo-link', title, text });

export function photoFigure(p: CardPhoto): HTMLElement {
  const img = h('img', {
    class: 'lb-card-photo-img', src: p.url, alt: p.alt, loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer',
    width: p.w || undefined, height: p.h || undefined,
  });
  const frame = h('a', { class: 'lb-card-photo-frame', href: p.page, target: '_blank', rel: 'noopener noreferrer', title: 'Open the photo on Wikimedia Commons' }, img);
  const credit = h('figcaption', { class: 'lb-card-photo-credit' },
    'Photo: ', link(p.page, p.author, `${p.author} – file page on Wikimedia Commons`), ', ',
    p.licenseUrl ? link(p.licenseUrl, p.license, 'Licence') : p.license,
    ' via Wikimedia Commons');
  const fig = h('figure', { class: 'lb-card-photo' }, frame, credit);
  img.addEventListener('load', () => fig.classList.add('is-loaded'), { once: true });
  img.addEventListener('error', () => fig.remove(), { once: true });
  return fig;
}
