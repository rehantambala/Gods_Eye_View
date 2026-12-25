// Provider selection and message translation for the assistant relay (llm.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveProvider, toOpenAI, fromOpenAI, relay, relayStream, COMPACT_TOOLS } from '../../llm.mjs';

test('no keys and no provider means no assistant', () => {
  assert.equal(resolveProvider({}), null);
  assert.equal(resolveProvider({ LLM_PROVIDER: 'none', GROQ_API_KEY: 'g' }), null);
});
test('a provider key alone selects that provider, free services first', () => {
  assert.equal(resolveProvider({ GROQ_API_KEY: 'g' }).id, 'groq');
  assert.equal(resolveProvider({ GEMINI_API_KEY: 'x' }).id, 'gemini');
  assert.equal(resolveProvider({ OPENROUTER_API_KEY: 'x', GROQ_API_KEY: 'g' }).id, 'groq');
  assert.equal(resolveProvider({ ANTHROPIC_API_KEY: 'a', GEMINI_API_KEY: 'g' }).id, 'gemini', 'a free key is preferred over a paid one');
  assert.equal(resolveProvider({ ANTHROPIC_API_KEY: 'a' }).id, 'anthropic');
  assert.equal(resolveProvider({ GOOGLE_API_KEY: 'x', LLM_PROVIDER: 'gemini' }).key, 'x', 'GOOGLE_API_KEY accepted for Gemini');
});
test('Ollama needs no key and uses the compact tool set by default', () => {
  const p = resolveProvider({ LLM_PROVIDER: 'ollama' });
  assert.equal(p.problem, undefined); assert.equal(p.key, ''); assert.equal(p.compact, true);
  assert.equal(p.base, 'http://127.0.0.1:11434/v1');
  assert.equal(resolveProvider({ LLM_PROVIDER: 'ollama', LLM_TOOLS: 'all' }).compact, false);
  assert.equal(resolveProvider({ LLM_PROVIDER: 'ollama', OLLAMA_BASE: 'http://gpu:11434/v1/' }).base, 'http://gpu:11434/v1', 'trailing slash removed');
});
test('missing settings are reported, not thrown', () => {
  assert.match(resolveProvider({ LLM_PROVIDER: 'groq' }).problem, /GROQ_API_KEY/);
  assert.match(resolveProvider({ LLM_PROVIDER: 'openai', LLM_API_KEY: 'k' }).problem, /LLM_BASE_URL/);
  assert.match(resolveProvider({ LLM_PROVIDER: 'openai', LLM_API_KEY: 'k', LLM_BASE_URL: 'http://x' }).problem, /LLM_MODEL/);
  assert.throws(() => resolveProvider({ LLM_PROVIDER: 'nonsense' }), /Unknown LLM_PROVIDER/);
});
test('LLM_MODEL and LLM_API_KEY override the presets', () => {
  const p = resolveProvider({ LLM_PROVIDER: 'groq', LLM_API_KEY: 'k', LLM_MODEL: 'm' });
  assert.equal(p.key, 'k'); assert.equal(p.model, 'm');
});

const TOOLS = [{ name: 'run_command', description: 'd', input_schema: { type: 'object', properties: { command: { type: 'string' } } } }];
test('a full tool round trip translates to chat-completions messages', () => {
  const { messages, tools } = toOpenAI({ system: 'S', tools: TOOLS, messages: [
    { role: 'user', content: 'watch the station' },
    { role: 'assistant', content: [{ type: 'text', text: 'One moment.' }, { type: 'tool_use', id: 't1', name: 'run_command', input: { command: 'track the ISS' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '{"reply":"Tracking"}' }] },
  ] });
  assert.deepEqual(messages[0], { role: 'system', content: 'S' });
  assert.deepEqual(messages[1], { role: 'user', content: 'watch the station' });
  assert.equal(messages[2].content, 'One moment.');
  assert.deepEqual(messages[2].tool_calls, [{ id: 't1', type: 'function', function: { name: 'run_command', arguments: '{"command":"track the ISS"}' } }]);
  assert.deepEqual(messages[3], { role: 'tool', tool_call_id: 't1', content: '{"reply":"Tracking"}' });
  assert.equal(messages.length, 4, 'a turn of only tool results adds no empty user message');
  assert.deepEqual(tools[0], { type: 'function', function: { name: 'run_command', description: 'd', parameters: TOOLS[0].input_schema } });
});
test('replies translate back, including missing ids, bad arguments and reasoning tags', () => {
  const a = fromOpenAI({ choices: [{ message: { content: null, tool_calls: [{ function: { name: 'run_command', arguments: '{"command":"x"}' } }, { id: 'b', function: { name: 'get_status', arguments: 'not json' } }] } }] });
  assert.equal(a.stop_reason, 'tool_use');
  assert.equal(a.content[0].name, 'run_command'); assert.deepEqual(a.content[0].input, { command: 'x' }); assert.ok(a.content[0].id, 'id generated');
  assert.deepEqual(a.content[1].input, {}, 'unparseable arguments become an empty object');
  const b = fromOpenAI({ choices: [{ message: { content: '<think>count first</think>There are 12 aircraft.' } }] });
  assert.deepEqual(b.content, [{ type: 'text', text: 'There are 12 aircraft.' }]); assert.equal(b.stop_reason, 'end_turn');
  assert.deepEqual(fromOpenAI({}).content, [{ type: 'text', text: '' }], 'empty reply does not throw');
});
test('relay posts to chat completions with a bearer key and maps errors', async () => {
  let seen;
  const fake = async (url, init) => { seen = { url, init, body: JSON.parse(init.body) }; return new Response(JSON.stringify({ choices: [{ message: { content: 'Hi.' } }] }), { status: 200 }); };
  const p = resolveProvider({ LLM_PROVIDER: 'groq', GROQ_API_KEY: 'gk', LLM_BASE_URL: 'http://mock/v1' });
  const out = await relay(p, { system: 'S', messages: [{ role: 'user', content: 'hello' }], tools: TOOLS }, fake);
  assert.equal(out.status, 200); assert.equal(out.json.content[0].text, 'Hi.');
  assert.equal(seen.url, 'http://mock/v1/chat/completions');
  assert.equal(seen.init.headers.authorization, 'Bearer gk');
  assert.equal(seen.body.model, 'llama-3.3-70b-versatile'); assert.equal(seen.body.tools.length, 1);
  assert.match(seen.body.messages[0].content, /^S\n\nRules:/, 'open models get the extra rules');
  const limited = await relay(p, { system: '', messages: [{ role: 'user', content: 'x' }], tools: [] }, async () => new Response('{"error":{"message":"rate limit"}}', { status: 429 }));
  assert.deepEqual(limited, { status: 429, json: { error: 'rate limit' } });
  const broken = await relay(p, { system: '', messages: [{ role: 'user', content: 'x' }], tools: [] }, async () => new Response('oops', { status: 500 }));
  assert.equal(broken.status, 502); assert.match(broken.json.error, /HTTP 500/);
});
test('the compact tool set keeps only the most useful tools', async () => {
  let body;
  const fake = async (_u, init) => { body = JSON.parse(init.body); return new Response('{"choices":[{"message":{"content":"ok"}}]}'); };
  const many = ['run_command', 'set_optics', 'get_status', 'open_panel', 'fly_to', 'track_object', 'set_layer', 'lookup', 'get_weather'].map((name) => ({ name, description: '', input_schema: { type: 'object', properties: {} } }));
  await relay(resolveProvider({ LLM_PROVIDER: 'ollama' }), { system: '', messages: [{ role: 'user', content: 'x' }], tools: many }, fake);
  assert.deepEqual(body.tools.map((t) => t.function.name).sort(), [...COMPACT_TOOLS].sort());
  assert.equal(body.temperature, 0.2);
});
test('Gemini requests use low reasoning effort and a larger budget for thinking', async () => {
  let seen;
  const fake = async (url, init) => { seen = { url, body: JSON.parse(init.body), headers: init.headers }; return new Response('{"choices":[{"message":{"content":"ok"}}]}'); };
  await relay(resolveProvider({ GEMINI_API_KEY: 'gk' }), { system: '', messages: [{ role: 'user', content: 'x' }], tools: [] }, fake);
  assert.equal(seen.url, 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
  assert.equal(seen.body.model, 'gemini-3.5-flash-lite'); assert.equal(seen.body.reasoning_effort, 'low'); assert.equal(seen.body.max_tokens, 8192);
  assert.equal(seen.headers.authorization, 'Bearer gk');
});
test('provider fields on tool calls (such as thought signatures) survive the round trip', () => {
  const back = fromOpenAI({ choices: [{ message: { tool_calls: [{ id: 'g1', function: { name: 'run_command', arguments: '{}' }, extra_content: { google: { thought_signature: 'SIG' } } }] } }] });
  assert.deepEqual(back.content[0].provider_extra, { google: { thought_signature: 'SIG' } });
  const { messages } = toOpenAI({ system: '', tools: [], messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: back.content }] });
  assert.deepEqual(messages[1].tool_calls[0].extra_content, { google: { thought_signature: 'SIG' } });
});
test('provider fields are removed before a request to Anthropic', async () => {
  let body;
  const fake = async (_u, init) => { body = JSON.parse(init.body); return new Response('{"content":[{"type":"text","text":"ok"}]}'); };
  await relay(resolveProvider({ ANTHROPIC_API_KEY: 'a' }), { system: '', tools: [], messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'n', input: {}, provider_extra: { google: {} } }] }] }, fake);
  assert.equal(body.messages[1].content[0].provider_extra, undefined);
});

const sse = (list) => { const bytes = new TextEncoder().encode(list.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('')); return new Response(new ReadableStream({ start(c) { for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7)); c.close(); } }), { headers: { 'content-type': 'text/event-stream' } }); };
const ASK = { system: 'S', messages: [{ role: 'user', content: 'x' }], tools: TOOLS };
test('OpenAI-style streams give text at once, hide thinking and assemble tool calls', async () => {
  const p = resolveProvider({ GROQ_API_KEY: 'g' }), d = (delta, finish_reason = null) => ({ choices: [{ delta, finish_reason }] });
  let got = [];
  const a = await relayStream(p, ASK, (t) => got.push(t), { fetchImpl: async () => sse([d({ content: '<thi' }), d({ content: 'nk>secret</think>Par' }), d({ content: 'is – 5 < 6' }, 'stop'), '[DONE]']) });
  assert.equal(got.join(''), 'Paris – 5 < 6'); assert.ok(got.length > 1); assert.equal(a.json.content[0].text, 'Paris – 5 < 6');
  got = [];
  const b = await relayStream(p, ASK, (t) => got.push(t), { fetchImpl: async () => sse([d({ tool_calls: [{ index: 0, id: 'c', function: { name: 'run_command', arguments: '{"comm' } }] }), d({ tool_calls: [{ index: 0, function: { arguments: 'and":"x"}' } }] }, 'tool_calls')]) });
  assert.deepEqual(b.json.content, [{ type: 'tool_use', id: 'c', name: 'run_command', input: { command: 'x' } }]); assert.equal(got.length, 0);
});
test('Claude streams keep thinking blocks for the next turn and report a cut-off reply', async () => {
  const p = resolveProvider({ ANTHROPIC_API_KEY: 'a' }); let sent, text = '';
  const ev = [{ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }, { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'SIG' } }, { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hello' } }, { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 't', name: 'n', input: {} } }, { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"a":1}' } }, { type: 'content_block_stop', index: 2 }, { type: 'message_delta', delta: { stop_reason: 'tool_use' } }];
  const run = (list) => relayStream(p, ASK, (t) => (text += t), { fetchImpl: async (_u, i) => { sent = JSON.parse(i.body); return sse(list); } });
  const r = await run([...ev, { type: 'message_stop' }]);
  assert.equal(text, 'Hello'); assert.equal(r.json.content[0].signature, 'SIG'); assert.deepEqual(r.json.content[2].input, { a: 1 }); assert.equal(r.json.stop_reason, 'tool_use');
  assert.equal(sent.stream, true); assert.equal(sent.output_config.effort, 'low'); assert.ok(sent.max_tokens >= 4096);
  assert.equal((await run(ev)).status, 502);
});
test('a provider that does not stream, or refuses, is handled', async () => {
  const p = resolveProvider({ GROQ_API_KEY: 'g' }); let text = '';
  const r = await relayStream(p, ASK, (t) => (text += t), { fetchImpl: async () => new Response('{"choices":[{"message":{"content":"Hi"}}]}', { headers: { 'content-type': 'application/json' } }) });
  assert.equal(text, 'Hi'); assert.equal(r.status, 200);
  assert.deepEqual(await relayStream(p, ASK, () => {}, { fetchImpl: async () => new Response('{"error":{"message":"bad key"}}', { status: 401 }) }), { status: 401, json: { error: 'bad key' } });
});

test('pictures are translated for OpenAI-style services; a busy model gives way to the spare; a refused key says so', async () => {
  const { toOpenAI, relay, relayStream, resolveProvider } = await import('../../llm.mjs');
  const pic = { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } };
  assert.deepEqual(toOpenAI({ system: '', messages: [{ role: 'user', content: [pic, { type: 'text', text: 'what is this' }] }], tools: [] }).messages, [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } }, { type: 'text', text: 'what is this' }] }]);
  const p = resolveProvider({ GEMINI_API_KEY: 'k' }), body = { system: 's', messages: [{ role: 'user', content: 'hi' }], tools: [] }, asked = [];
  const reply = (status, j) => new Response(JSON.stringify(j), { status, headers: { 'content-type': 'application/json' } });
  const busy = async (u, i) => { const m = JSON.parse(i.body).model; asked.push(m); return asked.length === 1 ? reply(429, { error: { message: 'quota' } }) : reply(200, { choices: [{ message: { content: 'hello' }, finish_reason: 'length' }] }); };
  const out = await relayStream(p, body, () => {}, { fetchImpl: busy });
  assert.equal(out.json.content[0].text, 'hello'); assert.equal(out.json.stop_reason, 'max_tokens'); assert.equal(asked[0], 'gemini-3.5-flash-lite'); assert.notEqual(asked[1], asked[0]);
  assert.equal((await relay(p, body, async () => reply(429, [{ error: { message: 'quota' } }]))).status, 429);
  const bad = await relay(p, body, async () => reply(400, [{ error: { message: 'API key not valid. Please pass a valid API key.' } }]));
  assert.equal(bad.status, 401); assert.match(bad.json.error, /not valid/);
});

test('a model that stays silent is left for the spare one', async () => {
  const { relayStream, resolveProvider } = await import('../../llm.mjs'); let n = 0;
  const p = { ...resolveProvider({ GEMINI_API_KEY: 'k' }), patience: 60 };
  const f = (u, i) => (++n === 1 ? new Promise((_, no) => i.signal.addEventListener('abort', () => no(i.signal.reason))) : Promise.resolve(new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }), { headers: { 'content-type': 'application/json' } })));
  const r = await relayStream(p, { system: '', messages: [{ role: 'user', content: 'x' }], tools: [] }, () => {}, { fetchImpl: f });
  assert.equal(r.json.content[0].text, 'ok'); assert.equal(n, 2);
});

test('the shared settings template holds no real keys', async () => {
  const { readFileSync } = await import('node:fs'), { parseEnv } = await import('node:util');
  const filled = Object.entries(parseEnv(readFileSync(new URL('../../.env.example', import.meta.url), 'utf8'))).filter(([k, v]) => /KEY|SECRET|CLIENT/.test(k) && v).map(([k]) => k);
  assert.deepEqual(filled, []);
});
