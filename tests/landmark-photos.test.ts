// Landmark photos: Wikidata P18 file names, Commons licence filter and author text (server/src/feeds/_commons.ts).
import { describe, expect, it } from 'vitest';
import { fileFromP18, freeLicense, plainText, toPhoto } from '../server/src/feeds/_commons.ts';
import { extrasQuery } from '../server/src/feeds/city-landmarks.ts';

const m = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { value: v }]));

describe('Commons photos', () => {
  it('reads the file name from a Wikidata P18 value', () => {
    expect(fileFromP18('http://commons.wikimedia.org/wiki/Special:FilePath/Reichstagsgeb%C3%A4ude%20von%20Westen.jpg')).toBe('Reichstagsgebäude von Westen.jpg');
    expect(fileFromP18('File:Berliner_Dom.jpg')).toBe('Berliner Dom.jpg');
  });

  it('keeps only free licences', () => {
    expect(freeLicense(m({ License: 'cc-by-sa-4.0', LicenseShortName: 'CC BY-SA 4.0' }))).toBe('CC BY-SA 4.0');
    expect(freeLicense(m({ License: 'cc-by-3.0-de', LicenseShortName: 'CC BY 3.0 de' }))).toBe('CC BY 3.0 DE');
    expect(freeLicense(m({ License: 'cc0', LicenseShortName: 'CC0' }))).toBe('CC0');
    expect(freeLicense(m({ License: 'pd', LicenseShortName: 'Public domain' }))).toBe('Public domain');
    expect(freeLicense(m({ LicenseShortName: 'GFDL' }))).toBeNull();
    expect(freeLicense(m({ License: 'cc-by-nc-2.0', LicenseShortName: 'CC BY-NC 2.0' }))).toBeNull();
    expect(freeLicense(m({ License: 'cc-by-sa-4.0', NonFree: 'true' }))).toBeNull();
  });

  it('turns the HTML author into short plain text', () => {
    expect(plainText('<a href="//commons.wikimedia.org/wiki/User:Foo" title="User:Foo">Foo&nbsp;Bar</a>')).toBe('Foo Bar');
    expect(plainText('<span>A</span><br/>B &amp; C')).toBe('A, B & C');
    expect(plainText('x'.repeat(200)).length).toBeLessThanOrEqual(90);
  });

  it('builds a photo only from a free upload.wikimedia.org thumbnail', () => {
    const ii = {
      thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/X.jpg/500px-X.jpg', thumbwidth: 500, thumbheight: 333,
      descriptionurl: 'https://commons.wikimedia.org/wiki/File:X.jpg', mime: 'image/jpeg',
      extmetadata: m({ License: 'cc-by-sa-3.0', LicenseShortName: 'CC BY-SA 3.0', LicenseUrl: 'http://creativecommons.org/licenses/by-sa/3.0', Artist: '<a href="x">Jane</a>' }),
    };
    expect(toPhoto(ii)).toEqual({
      url: ii.thumburl, w: 500, h: 333, page: ii.descriptionurl, author: 'Jane', license: 'CC BY-SA 3.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/3.0',
    });
    expect(toPhoto({ ...ii, extmetadata: m({ LicenseShortName: 'Fair use' }) })).toBeNull();
    expect(toPhoto({ ...ii, thumburl: 'https://example.com/x.jpg' })).toBeNull();
    expect(toPhoto({ ...ii, mime: 'video/webm' })).toBeNull();
    expect(toPhoto({ ...ii, extmetadata: m({ License: 'pd' }) })?.author).toBe('unknown author');
  });

  it('asks Wikidata for image and website of the picked landmarks', () => {
    const q = extrasQuery(['Q82425', 'Q151897']);
    expect(q).toContain('VALUES ?item { wd:Q82425 wd:Q151897 }');
    expect(q).toContain('wdt:P18');
  });
});

describe('Commons author text', () => {
  it('drops Commons boilerplate around the name', async () => {
    const { authorText } = await import('../server/src/feeds/_commons.ts');
    expect(authorText('No machine-readable author provided. <a href="//commons.wikimedia.org/wiki/User:X">BLueFiSH.as</a> assumed (based on copyright claims).')).toBe('BLueFiSH.as');
    expect(authorText('Photograph by <a href="x">Mike Peel</a> (<a href="https://www.mikepeel.net/">www.mikepeel.net</a>).')).toBe('Mike Peel');
    expect(authorText('De-okin (talk) 05:44, 31 July 2008 (UTC)')).toBe('De-okin');
    expect(authorText('<p>P. Darmochwal, <a>Sansculotte</a> at <a>de.wikipedia</a><br>\n</p>\n<b>Quellenangabe und Beleg an x erbeten.</b>')).toBe('P. Darmochwal, Sansculotte at de.wikipedia');
  });
  it('makes protocol-relative file pages absolute', () => {
    const p = toPhoto({ thumburl: 'https://thumb.wikimedia.org/a/500px-X.jpg', descriptionurl: '//commons.wikimedia.org/wiki/File:X.jpg', extmetadata: m({ License: 'cc0' }) });
    expect(p?.page).toBe('https://commons.wikimedia.org/wiki/File:X.jpg');
    expect(p?.author).toBe('unknown author');
  });
});

describe('Free Art License', () => {
  it('is kept with its own name', async () => {
    const { freeLicense } = await import('../server/src/feeds/_commons.ts');
    expect(freeLicense({ License: { value: 'fal' }, LicenseShortName: { value: 'FAL' } })).toBe('Free Art License');
    expect(freeLicense({ License: { value: 'gfdl' }, LicenseShortName: { value: 'GFDL' } })).toBeNull();
  });
});
