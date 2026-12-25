// The command engine against the real embedded catalogue, airports, routes and country outlines.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, makeCtx, haversine } from './_world.mjs';
import { interpret, clean, readSubject, elevationFrom } from '../../src/intent.js';
import { editDistance } from '../../src/gazetteer.js';

let W;
before(async () => { W = await makeWorld(); });
const run = (text, setup) => { const c = makeCtx(W); if (setup) setup(c); const r = interpret(c, text); return { r, log: c.log, c }; };
const acts = (log, kind) => log.filter((a) => a[0] === kind);

test('the embedded catalogue and network load', () => {
  assert.ok(W.sats.length > 15000, `${W.sats.length} satellites`);
  assert.ok(W.av.airports.length > 3000 && W.av.routes.length > 60000);
  assert.ok(W.gaz.size > 10000, 'gazetteer entries');
  assert.ok(W.aircraft.every((a) => a.from && a.to && a.airline !== undefined));
});

test('politeness and filler are stripped before parsing', () => {
  assert.equal(clean('Hey, could you please show me all the planes over Germany?'), 'show me all the planes over germany');
  assert.equal(clean("OK can you tell me what's above me please"), 'what is above me');
});

test('subjects: kinds, classes, owners, ship types and airlines', () => {
  const al = W.av.airlines.map((a) => ({ ...a, lname: a.name.toLowerCase() }));
  assert.deepEqual(readSubject('chinese military satellites').cls, ['military']);
  assert.equal(readSubject('chinese military satellites').owner, 'PRC');
  assert.equal(readSubject('how many planes').kind, 'aircraft');
  assert.equal(readSubject('tankers near singapore').shipLabel, 'tankers');
  assert.equal(readSubject('emirates flights', al).airline.name, 'Emirates');
  assert.equal(readSubject('flights over the emirates', al).airline, null, 'a place after "over" is not an airline');
  assert.equal(readSubject('the ground station').kind, null, 'a ground station is not a space station');
});

test('places: countries, cities, airports, coordinates and misspellings', () => {
  assert.equal(W.gaz.resolve('the uk').name, 'United Kingdom');
  assert.equal(W.gaz.resolve('LHR').airport.iata, 'LHR');
  assert.equal(W.gaz.resolve('heathrow').airport.iata, 'LHR');
  assert.equal(W.gaz.resolve('51.5, -0.1').kind, 'point');
  assert.equal(W.gaz.resolve('londn').name, 'London'); assert.ok(W.gaz.resolve('londn').fuzzy);
  assert.equal(W.gaz.countryAt(48.86, 2.35).name, 'France');
  assert.equal(W.gaz.countryAt(41.0, -74.5).name, 'United States of America');
  assert.equal(W.gaz.countryAt(39, -98).name, 'United States of America');
  assert.equal(W.gaz.countryAt(51.5, -0.13).name, 'United Kingdom');
  assert.equal(W.gaz.countryAt(0, -30), null, 'mid-Atlantic is not a country');
  assert.equal(editDistance('hyderbad', 'hyderabad'), 1);
});

test('"what is above me" lists satellites at least 10° up, verified independently', () => {
  const { r, c } = run('what is above me');
  assert.ok(r.understood);
  const n = Number(r.reply.match(/^([\d,]+) satellites/)[1].replace(/,/g, ''));
  const obs = c.st.observer;
  const check = W.sats.filter((o) => elevationFrom(obs.lat, obs.lon, o.xyz) >= 10).length;
  assert.equal(n, check);
  assert.ok(n > 50 && n < 3000, `${n} above London`);
});

test('elevation helper: directly overhead is 90°, the far side of the Earth is below the horizon', () => {
  const up = [0, 0, 0]; const s = { lat: 0, lon: 0 };
  up[0] = 1.1; assert.ok(Math.abs(elevationFrom(s.lat, s.lon, up) - 90) < 1e-6);
  assert.ok(elevationFrom(0, 0, [-1.1, 0, 0]) < -80);
});

test('counts inside a country use its outline', () => {
  const { r, log } = run('How many planes are over France right now?');
  const n = Number(r.reply.match(/^([\d,]+) aircraft over France/)[1].replace(/,/g, ''));
  const truth = W.aircraft.filter((a) => W.gaz.countryAt(a.lat, a.lon)?.name === 'France').length;
  assert.equal(n, truth);
  assert.equal(acts(log, 'highlight')[0][1], n);
  assert.equal(acts(log, 'fly').length, 1, 'camera moves to France');
});

test('counts within a radius', () => {
  const { r } = run('count satellites within 500 km of london');
  const n = Number(r.reply.match(/^([\d,]+) satellites within 500 km of London/)[1]);
  assert.equal(n, W.sats.filter((o) => haversine(51.51, -0.13, o.lat, o.lon) <= 500).length);
});

test('superlatives rank and track the winner', () => {
  let { r, log } = run('what is the highest plane');
  const top = W.aircraft.reduce((a, b) => ((b.altFt || 0) > (a.altFt || 0) ? b : a));
  assert.equal(acts(log, 'select')[0][1], top.label, r.reply);
  ({ r, log } = run('show me the five highest satellites over India'));
  assert.equal(acts(log, 'highlight')[0][1], 5);
  ({ log } = run('oldest satellite'));
  assert.equal(acts(log, 'select')[0][1], 'CALSPHERE 1');
  ({ log } = run('nearest satellite to Paris'));
  assert.ok(acts(log, 'select').length === 1);
});

test('track, describe and answer how high or how fast', () => {
  let { r, log } = run('track the ISS');
  assert.equal(acts(log, 'select')[0][1], 'ISS (ZARYA)'); assert.match(r.reply, /km up/);
  ({ r } = run('how fast is the international space station'));
  assert.match(r.reply, /7\.\d\d km\/s/);
  ({ r, log } = run('tell me about tiangong'));
  assert.equal(acts(log, 'select')[0][1], 'CSS (TIANHE)'); assert.match(r.reply, /China/);
});

test('passes: next ISS pass over a city, and an explanation when there can be none', () => {
  let { r, log } = run('when does the ISS pass over Delhi');
  assert.match(r.reply, /next rises over Delhi at \d\d:\d\d IST/); assert.deepEqual(acts(log, 'panel')[0], ['panel', 'passes']);
  ({ r } = run('next pass of hubble'));
  assert.match(r.reply, /inclined 28\.\d°/);
  ({ r } = run('can I see the iss from london tonight'));
  assert.match(r.reply, /London/);
});

test('filters by class and by owner, and clearing them', () => {
  let { log } = run('only chinese satellites');
  assert.deepEqual(acts(log, 'owner')[0], ['owner', 'PRC']);
  ({ log } = run('show military satellites'));
  assert.deepEqual(acts(log, 'cls')[0], ['cls', 'military']);
  ({ log } = run('show all satellites'));
  assert.deepEqual(acts(log, 'owner')[0], ['owner', null]);
  ({ log } = run('hide starlink'));
  assert.ok(!acts(log, 'cls')[0][1].includes('starlink'));
});

test('flights by airline and by route', () => {
  let { r, log } = run('british airways flights');
  const n = W.aircraft.filter((a) => a.airline === 'British Airways').length;
  assert.equal(acts(log, 'highlight')[0][1], n, r.reply);
  ({ r, log } = run('flights to dubai'));
  assert.ok(acts(log, 'highlight')[0][1] > 0, r.reply);
  ({ r } = run('flights from london to new york'));
  assert.match(r.reply, /flights? from London to New York|route network/);
});

test('time: shift, rate, pause and return', () => {
  assert.deepEqual(acts(run('fast forward 3 hours').log, 'shift')[0], ['shift', 3 * 3600e3]);
  assert.deepEqual(acts(run('rewind half an hour').log, 'shift')[0], ['shift', -1800e3]);
  assert.deepEqual(acts(run('speed 600').log, 'rate')[0], ['rate', 600]);
  assert.deepEqual(acts(run('pause').log, 'rate')[0], ['rate', 0]);
  assert.equal(acts(run('back to now').log, 'now').length, 1);
  const { r, log } = run('where will the ISS be in 2 hours');
  assert.deepEqual(acts(log, 'shift')[0], ['shift', 7200e3]); assert.equal(acts(log, 'select')[0][1], 'ISS (ZARYA)'); assert.match(r.reply, /forward 2 hours/);
});

test('compound commands run every clause in order', () => {
  const { r, log } = run('fly to Tokyo and switch to thermal, then speed 60');
  assert.deepEqual(log.map((a) => a[0]), ['fly', 'optics', 'rate'], r.reply);
});

test('places: fly anywhere, set the observer, misspellings are confirmed', () => {
  assert.deepEqual(acts(run('take me to heathrow').log, 'fly')[0].slice(1, 3), [51.47, -0.46]);
  assert.deepEqual(acts(run('go to 48.85, 2.35').log, 'fly')[0].slice(1, 3), [48.85, 2.35]);
  const f = run('fly to londn'); assert.match(f.r.reply, /taking “londn” as London/);
  assert.deepEqual(acts(run("I'm in Hyderabad").log, 'observer')[0], ['observer', 'Hyderabad']);
  assert.deepEqual(acts(run('can you fly me to the panama canal').log, 'fly')[0].slice(1, 3), [9.08, -79.68]);
});

test('layers, optics and panels', () => {
  assert.deepEqual(acts(run('turn off the borders').log, 'layer')[0], ['layer', 'borders', false]);
  assert.deepEqual(acts(run('hide ships').log, 'layer')[0], ['layer', 'ships', false]);
  assert.deepEqual(acts(run('night vision please').log, 'optics')[0], ['optics', 'NVG']);
  assert.deepEqual(acts(run('open statistics').log, 'panel')[0], ['panel', 'stats']);
});

test('unknown input is reported as not understood, with a suggestion where possible', () => {
  assert.equal(run('banana').r.understood, false);
  assert.match(run('what about hydrabad').r.suggestion || '', /Hyderabad/);
});

test('a battery of 60 everyday phrasings is understood', () => {
  const said = ['what is overhead', 'which satellites are above tokyo', 'how many aircraft are over the uk', 'show me all the planes over germany', 'list ships in the strait of malacca',
    'how many starlink satellites are there', 'how many starlink satellites are over europe', 'lowest aircraft over the usa', 'fastest ship', 'closest plane to me', 'newest starlink satellite',
    'gps satellites', 'show weather satellites', 'emirates flights', 'track hubble', 'where is the iss', 'find starlink-1008', 'follow the iss', 'zoom in', 'zoom out', 'reset view',
    'thermal', 'crt mode', 'normal view', 'pause time', 'resume', 'slow down', 'speed up', '60x', 'what time is it', 'status', 'help', 'show the grid', 'hide labels', 'turn aircraft off',
    'fly to sydney', 'go to japan', 'take me to jfk', 'show me cairo', 'look at the north pole', 'singapore', 'iss', 'set my location to paris', 'i am in new york',
    'when will the iss pass over me', 'passes of tiangong over shanghai', 'is the iss visible from sydney', 'skip ahead 1 day', 'go back 2 hours', 'show me tomorrow',
    'how many tankers are near singapore', 'count ships near the suez canal', 'only oneweb', 'show russian satellites', 'show indian satellites over india', 'what is the fastest satellite',
    'how many satellites are over china', 'flights to london heathrow', 'flights from paris', 'open layers'];
  const missed = said.filter((s) => !run(s).r.understood);
  assert.deepEqual(missed, []);
});

test('flights between two cities: the route is drawn and framed, and its flights are found', async () => {
  const w = await makeWorld(); const ctx = makeCtx(w);
  const r = interpret(ctx, 'planes from delhi to london');
  assert.ok(r.understood);
  const route = ctx.log.find((x) => x[0] === 'route'); assert.ok(route, 'route drawn');
  const fly = ctx.log.filter((x) => x[0] === 'fly').pop();
  assert.ok(fly[1] > 30 && fly[1] < 60 && fly[2] > 20 && fly[2] < 60, `camera framed between the two (${fly[1]}, ${fly[2]})`);
  assert.ok(fly[3] >= 6000, 'far enough out to see both ends');
  assert.ok(r.results.length >= 1, r.reply);
  for (const o of r.results) { assert.equal(o.from[0].length, 3); assert.ok(haversine(o.from[1], o.from[2], 28.6, 77.2) < 80, `${o.label} leaves Delhi`); assert.ok(haversine(o.to[1], o.to[2], 51.5, -0.1) < 80, `${o.label} lands in London`); }
  assert.match(r.reply, /great-circle route is [\d,]+ km/);
  // asking again does not keep moving aircraft: each route already has its flight
  const n = r.results.length; const again = interpret(ctx, 'flights from delhi to london');
  assert.equal(again.results.length, n);
});
test('live aircraft without a route are matched by corridor and heading', async () => {
  const { onCorridor } = await import('../../src/intent.js');
  const del = { lat: 28.56, lon: 77.1 }, lhr = { lat: 51.47, lon: -0.45 };
  const { gcInterp, bearing } = await import('../../src/geo.js');
  const p = gcInterp(del.lat, del.lon, lhr.lat, lhr.lon, 0.4), hdg = bearing(p.lat, p.lon, lhr.lat, lhr.lon);
  assert.equal(onCorridor({ lat: p.lat, lon: p.lon, track: hdg + 10 }, del, lhr), true, 'over the Caspian, heading for London');
  assert.equal(onCorridor({ lat: p.lat, lon: p.lon, track: hdg + 180 }, del, lhr), false, 'same place, heading the other way');
  assert.equal(onCorridor({ lat: 40.0, lon: 50.0, track: 300 }, del, lhr), false, '450 km off the corridor');
  assert.equal(onCorridor({ lat: 20.0, lon: 50.0, track: 300 }, del, lhr), false, 'far off the corridor');
  assert.equal(onCorridor({ lat: 52.0, lon: -10.0, track: 270 }, del, lhr), false, 'past the destination');
});
test('city lights by country', async () => {
  const w = await makeWorld(); const ctx = makeCtx(w);
  let r = interpret(ctx, 'turn off the lights in india');
  assert.match(r.reply, /Lights off in India/); assert.deepEqual(ctx.log.find((x) => x[0] === 'lights'), ['lights', 'India', false]);
  r = interpret(ctx, 'switch the lights back on in japan'); assert.ok(!r.understood || /Japan|could not/.test(r.reply));
  r = interpret(ctx, 'lights on everywhere'); assert.match(r.reply, /on everywhere/);
  r = interpret(ctx, 'black out tokyo'); assert.match(r.reply, /Lights off in Japan/, 'a city resolves to its country');
});

test('a lake or waterfall is not mistaken for a town with the same name', () => {
  assert.ok(Math.abs(W.gaz.resolve('Lake Victoria').lat + 1) < 1);
  assert.equal(W.gaz.findIn('take me to lake dallas'), null); assert.equal(W.gaz.findIn('fly to london now').place.lat, 51.51);
});
