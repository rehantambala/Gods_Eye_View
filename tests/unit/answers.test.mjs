import { test } from 'node:test';
import assert from 'node:assert/strict';
import { skyAnswer, weatherPlace, weather, lookup, markdown, needsModel } from '../../src/answers.js';
const seen = [];
const env = { time: Date.parse('2026-12-25T17:00:00Z'), observer: { name: 'Hyderabad', lat: 17.39, lon: 78.49 }, place: (n) => ({ delhi: { name: 'Delhi', lat: 28.61, lon: 77.21 }, tokyo: { name: 'Tokyo', lat: 35.68, lon: 139.69 } }[n] || null), view: (v) => seen.push(v), jump: (e) => seen.push(e.kind) };
test('questions about the Sun and Moon are computed', () => {
  const is = (q, re) => assert.match(skyAnswer(q, env) || '(nothing)', re, q);
  is('Show me the moon', /Off to the Moon/); is('take me to the Moon!', /Off to the Moon/); is('show me the sun', /Sun rising/); is('back to earth', /Back/); assert.deepEqual(seen, ['moon', 'moon', 'sun', 'earth']);
  is('what phase is the moon?', /9\d% lit/); is('how far is the moon', /3[5-9]\d,\d{3} km/); is("where's the moon right now", /From Hyderabad the Moon/); is('where is the sun', /below the horizon/);
  is('when is sunrise in Delhi', /Delhi is at 07:1\d IST on 26 December 2026/); is('is it night in Tokyo', /night in Tokyo/); is('next full moon', /January 2027/);
  is('next solar eclipse', /annular.*6 February 2027/); is('show the next eclipse', /Moved to/); assert.equal(seen.at(-1), 'annular');
});
test('other questions are left for the assistant', () => { for (const q of ['who walked on the moon', 'how was the moon formed', 'what is the moon', 'why is the sun hot', 'track the ISS', 'when is sunset in Narnia', 'moon landing date']) assert.equal(skyAnswer(q, env), null, q); });
test('weather questions name a place and read the service', async () => {
  assert.equal(weatherPlace('what is the weather in London?').name, 'london'); assert.equal(weatherPlace('how hot is it').name, ''); assert.equal(weatherPlace('weather satellites over India'), null);
  const f = async () => new Response(JSON.stringify({ current: { weather_code: 61, temperature_2m: 8.4, apparent_temperature: 5.1, relative_humidity_2m: 90, wind_speed_10m: 20 } }));
  assert.equal(await weather({ name: 'London', lat: 51.5, lon: -0.1 }, f), 'London: light rain, 8 °C (feels like 5 °C), humidity 90%, wind 20 km/h.');
});
test('lookup orders articles, skips disambiguation pages and searches for the topic', async () => {
  let url; const f = async (u) => { url = new URL(u); return new Response(JSON.stringify({ query: { pages: { 1: { index: 2, title: 'B', extract: 'b', fullurl: 'u' }, 2: { index: 1, title: 'A', extract: 'a', fullurl: 'u' }, 3: { index: 0, title: 'C', extract: 'c', pageprops: { disambiguation: '' } } } } })); };
  assert.deepEqual((await lookup('What is a black hole?', 'https://w', f)).map((x) => x.title), ['A', 'B']); assert.equal(url.searchParams.get('gsrsearch'), 'black hole');
  assert.ok(needsModel('write a poem') && needsModel('2+2') && !needsModel('who invented the telescope'));
});
test('replies are formatted without letting HTML through', () => {
  assert.equal(markdown('**Hi** there\n\n- a\n- b\n\n1. c'), '<p><strong>Hi</strong> there</p><ul><li>a</li><li>b</li></ul><ol><li>c</li></ol>');
  const bad = markdown('<img src=x onerror=alert(1)> [x](javascript:alert(1)) [y](https://a.b/"onclick="z)\n```\n<script>\n```'); assert.ok(!/<img|<script|href="javascript|" ?onclick=/.test(bad), bad);
});

test('general questions go to a connected model; globe commands stay instant', async () => {
  const { prefersModel } = await import('../../src/answers.js');
  for (const q of ['what is the fastest plane ever', 'show the biggest city in the world', 'how many satellites did India launch', 'why is the sky blue', 'write a poem about the moon', 'go to Paris and tell me about the Eiffel tower', 'x'.repeat(200)]) assert.ok(prefersModel(q), q);
  for (const q of ['track the ISS', 'go to Paris', 'how many planes are over France', 'the five highest satellites over India', 'what is above me', 'show me the moon', 'flights from Delhi to London', 'turn off the lights in India', 'fastest plane over Japan']) assert.ok(!prefersModel(q), q);
});
test('files that usually hold keys are never attached', async () => {
  const { isSecret, isText, readFile } = await import('../../src/attach.js');
  for (const n of ['.env', '.env.local', 'server.pem', 'id_rsa']) assert.ok(isSecret(n), n);
  assert.ok(!isSecret('notes.txt')); assert.ok(isText({ name: 'data.csv', type: '' })); assert.ok(!isText({ name: 'a.zip', type: 'application/zip' }));
  await assert.rejects(readFile({ name: '.env', type: 'text/plain' }), /keys/);
  assert.deepEqual(await readFile(new File(['a,b'], 'd.csv', { type: 'text/csv' })), { name: 'd.csv', text: 'a,b' });
});
