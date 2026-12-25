// Photograph and summary lookups (src/media.js), without the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFor, fromSummary, plausible, createMedia } from '../../src/media.js';

test('well-known satellites map to their own articles', () => {
  assert.equal(planFor({ kind: 'satellite', label: 'ISS (ZARYA)' }).title, 'International Space Station');
  assert.equal(planFor({ kind: 'satellite', label: 'CSS (TIANHE)' }).title, 'Tiangong space station');
  assert.equal(planFor({ kind: 'satellite', label: 'HST' }).title, 'Hubble Space Telescope');
  assert.equal(planFor({ kind: 'satellite', label: 'NOAA 19' }).title, 'NOAA-19');
  assert.equal(planFor({ kind: 'satellite', label: 'LANDSAT 9' }).title, 'Landsat 9');
});
test('constellation members say the image shows the constellation', () => {
  const p = planFor({ kind: 'satellite', label: 'STARLINK-1007', cls: 'starlink' });
  assert.equal(p.title, 'Starlink'); assert.match(p.note, /constellation/);
  assert.match(planFor({ kind: 'satellite', label: 'COSMOS 2251 DEB', cls: 'debris' }).note, /collision/);
  assert.equal(planFor({ kind: 'satellite', label: 'SL-16 R/B', cls: 'debris' }).title, 'Space debris');
});
test('unknown satellites are searched, with the class as a labelled fallback', () => {
  const p = planFor({ kind: 'satellite', label: 'CARTOSAT-2F', cls: 'eo' });
  assert.equal(p.title, 'Cartosat-2F');
  const q = planFor({ kind: 'satellite', label: 'OBSCURESAT 4 (XYZ)', cls: 'eo' });
  assert.equal(q.search, 'OBSCURESAT 4 satellite'); assert.equal(q.fallback, 'Earth observation satellite'); assert.match(q.fallbackNote, /class/);
});
test('aircraft and vessels are never presented as photographs of the object itself', () => {
  assert.match(planFor({ kind: 'aircraft', airline: 'Air India' }).note, /not this aircraft/);
  assert.equal(planFor({ kind: 'aircraft', airline: 'Air India' }).title, 'Air India');
  assert.match(planFor({ kind: 'ship', type: 'Tanker' }).note, /not this vessel/);
  assert.equal(planFor({ kind: 'ship', type: 'Cargo' }).title, 'Container ship');
});
test('places use their own names; cities can fall back to "city, country"', () => {
  assert.equal(planFor({ kind: 'country', name: 'India' }).title, 'India');
  assert.equal(planFor({ kind: 'city', name: 'Hyderabad', country: 'India' }).alt, 'Hyderabad, India');
  assert.equal(planFor({ kind: 'airport', name: 'x', airport: { name: 'Rajiv Gandhi International Airport', city: 'Hyderabad' } }).title, 'Rajiv Gandhi International Airport');
  assert.equal(planFor({ kind: 'point', name: '10N' }), null);
});
test('summaries: disambiguation refused, long text trimmed, modest originals preferred', () => {
  assert.equal(fromSummary({ type: 'disambiguation', extract: 'x' }), null);
  assert.equal(fromSummary({ type: 'standard', extract: '' }), null);
  const r = fromSummary({ type: 'standard', title: 'T', extract: 'word '.repeat(200), thumbnail: { source: 'small.jpg', width: 320, height: 200 }, originalimage: { source: 'big.jpg', width: 1200, height: 800 }, content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/T' } } });
  assert.ok(r.extract.length <= 421 && r.extract.endsWith('…'));
  assert.equal(r.image, 'big.jpg'); assert.equal(r.page, 'https://en.wikipedia.org/wiki/T');
  assert.equal(fromSummary({ type: 'standard', title: 'T', extract: 'x', thumbnail: { source: 's.jpg', width: 320 }, originalimage: { source: 'huge.jpg', width: 6000 } }).image, 's.jpg');
});
test('search hits must share a meaningful word with the query', () => {
  assert.equal(plausible('Cartosat-2 series', 'CARTOSAT 2F'), true);
  assert.equal(plausible('List of rivers of India', 'OBSCURESAT 4'), false);
  assert.equal(plausible('Anything', '4 5'), false, 'numbers alone are not enough');
});

function fakeWiki(pages, log = []) {
  return async (url) => {
    log.push(url);
    const u = new URL(url);
    if (u.pathname.startsWith('/api/rest_v1/page/summary/')) {
      const t = decodeURIComponent(u.pathname.split('/').pop()).replace(/_/g, ' ');
      return pages[t] ? new Response(JSON.stringify({ type: 'standard', title: t, extract: pages[t], thumbnail: { source: `https://img/${t}.jpg`, width: 320, height: 180 } })) : new Response('{}', { status: 404 });
    }
    if (u.pathname === '/w/api.php') return new Response(JSON.stringify({ query: { search: Object.keys(pages).filter((k) => k.toLowerCase().includes(u.searchParams.get('srsearch').split(' ')[0].toLowerCase())).map((title) => ({ title })) } }));
    return new Response('{}', { status: 404 });
  };
}
test('lookup follows title, then search, then the class article, and caches', async () => {
  const log = [];
  const m = createMedia({ base: 'https://wiki.test', fetchImpl: fakeWiki({ 'International Space Station': 'A station.', 'Gaofen 7': 'An imaging satellite.', 'Earth observation satellite': 'A class.' }, log) });
  const iss = await m.lookup({ kind: 'satellite', label: 'ISS (ZARYA)' });
  assert.equal(iss.title, 'International Space Station'); assert.equal(iss.image, 'https://img/International Space Station.jpg'); assert.equal(iss.note, null);
  const n = log.length; await m.lookup({ kind: 'satellite', label: 'ISS (ZARYA)' }); assert.equal(log.length, n, 'second lookup is cached');
  assert.equal((await m.lookup({ kind: 'satellite', label: 'GAOFEN-7', cls: 'eo' })).title, 'Gaofen 7', 'found by search');
  const f = await m.lookup({ kind: 'satellite', label: 'UNKNOWNSAT 9', cls: 'eo' });
  assert.equal(f.title, 'Earth observation satellite'); assert.match(f.note, /class/);
});
test('lookup never throws and is silent when disabled or offline', async () => {
  assert.equal(await createMedia({ fetchImpl: async () => { throw new Error('offline'); } }).lookup({ kind: 'country', name: 'India' }), null);
  assert.equal(await createMedia({ enabled: false, fetchImpl: () => assert.fail('no request') }).lookup({ kind: 'country', name: 'India' }), null);
});
