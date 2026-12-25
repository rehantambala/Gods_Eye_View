// Assistant providers for the command relay.
//
// The browser always speaks the Anthropic Messages shape (text, tool_use and tool_result blocks).
// For every other provider the server translates that shape to the OpenAI chat-completions format,
// which Ollama, Groq, OpenRouter and Google Gemini all accept, and translates the reply back.
// The browser therefore needs no change when the provider changes.

/** Built-in provider settings. Model names are defaults only; set LLM_MODEL to override. */
export const PRESETS = {
  anthropic: { label: 'Claude', base: 'https://api.anthropic.com', model: 'claude-haiku-5-5', keyEnv: 'ANTHROPIC_API_KEY', format: 'anthropic', cost: 'paid' },
  ollama: { label: 'Ollama (local)', base: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', keyEnv: null, format: 'openai', cost: 'free, runs on your machine', compact: true },
  groq: { label: 'Groq', base: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', keyEnv: 'GROQ_API_KEY', format: 'openai', cost: 'free tier' },
  openrouter: { label: 'OpenRouter', base: 'https://openrouter.ai/api/v1', model: 'meta-llama/llama-3.3-70b-instruct:free', keyEnv: 'OPENROUTER_API_KEY', format: 'openai', cost: 'free models' },
  // Measured 26 December 2026 on a free key: the lite model began its reply in 1.9 s, the full one took 7 s to over 25 s.
  // Gemini 3 models always think; a low effort keeps replies quick and leaves room in the token budget.
  gemini: { label: 'Gemini', base: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.5-flash-lite', keyEnv: 'GEMINI_API_KEY', format: 'openai', cost: 'free tier', maxTokens: 8192, spare: ['gemini-3.8-flash'], extra: { reasoning_effort: 'low' } },
  openai: { label: 'OpenAI-compatible', base: null, model: null, keyEnv: 'OPENAI_API_KEY', format: 'openai', cost: 'depends on the service' },
};

/** Tools sent to small local models. Fewer tools gives noticeably more reliable tool calls. */
export const COMPACT_TOOLS = ['run_command', 'get_status', 'fly_to', 'track_object', 'lookup', 'get_weather'];

/**
 * Work out the provider from the environment.
 * LLM_PROVIDER chooses explicitly; otherwise the first key found decides, in the order
 * Gemini, Groq, OpenRouter, Anthropic (free services first). Ollama is never chosen implicitly because it needs a local service.
 * Returns null when no assistant is configured.
 */
export function resolveProvider(env = process.env) {
  let id = String(env.LLM_PROVIDER || '').trim().toLowerCase();
  if (!id) id = ['gemini', 'groq', 'openrouter', 'anthropic'].find((p) => env[PRESETS[p].keyEnv]) || '';
  if (!id || id === 'none' || id === 'off') return null;
  const p = PRESETS[id];
  if (!p) throw new Error(`Unknown LLM_PROVIDER "${id}". Use one of: ${Object.keys(PRESETS).join(', ')}, none.`);
  const key = env.LLM_API_KEY || (p.keyEnv ? env[p.keyEnv] : '') || (id === 'gemini' ? env.GOOGLE_API_KEY : '') || '';
  const base = (env.LLM_BASE_URL || (id === 'anthropic' ? env.ANTHROPIC_BASE : id === 'ollama' ? env.OLLAMA_BASE : '') || p.base || '').replace(/\/+$/, '');
  const model = env.LLM_MODEL || (id === 'anthropic' ? env.ANTHROPIC_MODEL : '') || p.model;
  if (p.keyEnv && !key) return { id, ...p, base, model, problem: `${p.keyEnv} (or LLM_API_KEY) is not set` };
  if (!base) return { id, ...p, base, model, problem: 'LLM_BASE_URL is not set' };
  if (!model) return { id, ...p, base, model, problem: 'LLM_MODEL is not set' };
  const compact = env.LLM_TOOLS ? env.LLM_TOOLS === 'compact' : !!p.compact;
  return { id, ...p, base, model, key, compact };
}

// ---------- translation: Anthropic shape -> OpenAI chat completions ----------
const textOf = (content) => (typeof content === 'string' ? content : content.filter((c) => c.type === 'text').map((c) => c.text).join('\n'));

export function toOpenAI({ system, messages, tools }) {
  const out = [];
  if (system) out.push({ role: 'system', content: system });
  for (const m of messages) {
    if (typeof m.content === 'string') { out.push({ role: m.role, content: m.content }); continue; }
    if (m.role === 'assistant') {
      // provider_extra carries provider-specific fields (such as Gemini's thought signatures) back unchanged
      const calls = m.content.filter((c) => c.type === 'tool_use').map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input || {}) }, ...(c.provider_extra ? { extra_content: c.provider_extra } : {}) }));
      out.push({ role: 'assistant', content: textOf(m.content) || null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    // a user turn may carry tool results, ordinary text, or both
    for (const c of m.content) {
      if (c.type === 'tool_result') out.push({ role: 'tool', tool_call_id: c.tool_use_id, content: typeof c.content === 'string' ? c.content : JSON.stringify(c.content) });
    }
    const text = textOf(m.content), pics = m.content.filter((c) => c.type === 'image' && c.source?.type === 'base64').map((c) => ({ type: 'image_url', image_url: { url: `data:${c.source.media_type};base64,${c.source.data}` } }));
    if (pics.length) out.push({ role: 'user', content: [...pics, ...(text ? [{ type: 'text', text }] : [])] });
    else if (text) out.push({ role: 'user', content: text });
  }
  return {
    messages: out,
    tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })),
  };
}

/** Translate one chat-completions reply back into Messages content blocks. */
export function fromOpenAI(reply) {
  const msg = reply && reply.choices && reply.choices[0] && reply.choices[0].message;
  if (!msg) return { content: [{ type: 'text', text: '' }] };
  const content = [];
  if (msg.content && String(msg.content).trim()) content.push({ type: 'text', text: stripThinking(String(msg.content)) });
  (msg.tool_calls || []).forEach((c, i) => {
    let input = {};
    try { input = typeof c.function.arguments === 'string' ? JSON.parse(c.function.arguments || '{}') : c.function.arguments || {}; } catch { input = {}; }
    content.push({ type: 'tool_use', id: c.id || `call_${i}_${Date.now().toString(36)}`, name: c.function.name, input, ...(c.extra_content ? { provider_extra: c.extra_content } : {}) });
  });
  if (!content.length) content.push({ type: 'text', text: '' });
  return { role: 'assistant', content, stop_reason: content.some((c) => c.type === 'tool_use') ? 'tool_use' : reply.choices[0].finish_reason === 'length' ? 'max_tokens' : 'end_turn' };
}
// some open models emit their reasoning inside <think> tags; the operator only needs the answer
const stripThinking = (s) => s.replace(/<think>[\s\S]*?<\/think>/g, '').trim();

/** Anthropic rejects unknown block fields, so fields carried for other providers are removed. */
const stripExtras = (messages) => messages.map((m) => (typeof m.content === 'string' ? m : { ...m, content: m.content.map(({ provider_extra, ...c }) => c) }));

/** Short instructions added for open models, which follow tool conventions less reliably than Claude. */
const OPEN_MODEL_NOTE = '\n\nRules: call at most one tool at a time. Pass tool arguments as JSON matching the schema. Call a tool only when it is needed; answer everything else directly. Take live counts, positions and times only from tool results; never invent them.';

/**
 * Send one relay request to the configured provider.
 * body: { system, messages, tools } in the Messages shape, already validated.
 * Returns { status, json } where json is a Messages-shaped reply or { error }.
 */
export async function relay(provider, body, fetchImpl = fetch) {
  const r = await ask(provider, body, fetchImpl);
  if (provider.format === 'anthropic') return { status: r.status, json: await r.json().catch(() => ({ error: 'invalid reply from provider' })) };
  const j = await r.json().catch(() => null);
  if (!r.ok) return refusal(r, j);
  return { status: 200, json: fromOpenAI(j) };
}

/**
 * Send the request. Free tiers count each model separately and are often busy, so when a model is out of quota,
 * overloaded or withdrawn the provider's spare models are tried. A model the owner chose with LLM_MODEL still goes first.
 */
async function ask(provider, body, fetchImpl, stream = false, signal) {
  const models = [provider.model, ...(provider.spare || []).filter((m) => m !== provider.model)]; let r, error;
  for (const [i, model] of models.entries()) {
    // a model that says nothing is left for the next one; the clock stops as soon as it starts to answer
    const quiet = new AbortController(), clock = i < models.length - 1 ? setTimeout(() => quiet.abort(new Error(model + ' did not answer in time')), provider.patience || 9000) : null;
    const { url, init } = request({ ...provider, model }, body, stream, signal ? AbortSignal.any([signal, quiet.signal]) : quiet.signal);
    try { r = await fetchImpl(url, init); error = null; } catch (e) { if (signal?.aborted) throw e; error = e; continue; } finally { clearTimeout(clock); }
    if (r.ok || ![404, 429, 500, 503].includes(r.status)) break;
  }
  if (!r) throw error;
  return r;
}
const refusal = (r, j) => { const e = Array.isArray(j) ? j[0] : j, error = (e && (e.error?.message || e.error)) || `provider HTTP ${r.status}`;
  return { status: r.status === 429 ? 429 : r.status === 401 || r.status === 403 || /api.?key/i.test(String(error)) ? 401 : 502, json: { error } }; };

/** The HTTP request for one turn, in the provider's own format. */
function request(provider, body, stream = false, signal) {
  let tools = body.tools;
  if (provider.compact) tools = tools.filter((t) => COMPACT_TOOLS.includes(t.name));
  if (provider.format === 'anthropic') {
    // current models think before answering, and that counts against max_tokens; low effort keeps replies quick
    const effort = /^claude-(haiku|sonnet|opus|fable)-5/.test(provider.model) ? { output_config: { effort: 'low' } } : {};
    return { url: `${provider.base}/v1/messages`, init: { signal,
      method: 'POST',
      headers: { 'x-api-key': provider.key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: provider.model, max_tokens: 8000, ...effort, ...(stream ? { stream: true } : {}), system: body.system, messages: stripExtras(body.messages), tools }),
    } };
  }
  const { messages, tools: fnTools } = toOpenAI({ system: body.system + OPEN_MODEL_NOTE, messages: body.messages, tools });
  const headers = { 'content-type': 'application/json' };
  if (provider.key) headers.authorization = 'Bearer ' + provider.key;
  if (provider.id === 'openrouter') { headers['http-referer'] = 'https://github.com/rehantambala/gods-eye-view'; headers['x-title'] = "God's Eye View"; }
  return { url: `${provider.base}/chat/completions`, init: { signal,
    method: 'POST', headers,
    body: JSON.stringify({ model: provider.model, max_tokens: provider.maxTokens || 2048, ...(stream ? { stream: true } : {}), temperature: 0.2, ...(provider.extra || {}), messages, ...(fnTools.length ? { tools: fnTools, tool_choice: 'auto' } : {}) }),
  } };
}

/** Server-sent events of a response body, as parsed JSON. */
async function* events(body) {
  const dec = new TextDecoder(); let buf = '';
  const parse = (line) => { const m = line.match(/^data:\s*(.*?)\r?$/); if (!m || m[1] === '[DONE]') return null; try { return JSON.parse(m[1]); } catch { return null; } };
  for await (const chunk of body) {
    buf += dec.decode(chunk, { stream: true });
    let i; while ((i = buf.indexOf('\n')) >= 0) { const e = parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (e) yield e; }
  }
  const e = parse(buf); if (e) yield e;
}
/** Passes text on as it arrives, holding back anything inside <think> tags. */
function thinkFilter(emit) {
  let buf = '', inside = false;
  const partial = (s, tag) => { for (let n = Math.min(tag.length - 1, s.length); n > 0; n--) if (tag.startsWith(s.slice(-n))) return n; return 0; };
  return (text, last = false) => {
    buf += text;
    for (;;) {
      const tag = inside ? '</think>' : '<think>', i = buf.indexOf(tag);
      if (i >= 0) { if (!inside && i) emit(buf.slice(0, i)); buf = buf.slice(i + tag.length); inside = !inside; continue; }
      const keep = last ? 0 : partial(buf, tag);
      if (!inside && buf.length > keep) emit(buf.slice(0, buf.length - keep));
      buf = keep ? buf.slice(-keep) : ''; return;
    }
  };
}

/**
 * Like relay, but calls emit(text) as the answer is written. Resolves to the same { status, json }.
 * A provider that ignores the request to stream and sends one JSON reply still works.
 */
export async function relayStream(provider, body, emit, { fetchImpl = fetch, signal } = {}) {
  const r = await ask(provider, body, fetchImpl, true, signal);
  const anthropic = provider.format === 'anthropic';
  if (!r.ok || !/event-stream/.test(r.headers.get('content-type') || '')) {
    const j = await r.json().catch(() => null);
    if (!r.ok) return refusal(r, j);
    const json = anthropic ? j : fromOpenAI(j);
    for (const c of (json && json.content) || []) if (c.type === 'text' && c.text) emit(c.text);
    return { status: 200, json };
  }
  if (anthropic) {
    const content = [], args = []; let stop = null;
    for await (const e of events(r.body)) {
      if (e.type === 'error') return { status: 502, json: { error: e.error?.message || 'the provider stopped' } };
      if (e.type === 'content_block_start') { content[e.index] = { ...e.content_block }; args[e.index] = ''; if (e.content_block.type === 'text' && e.content_block.text) emit(e.content_block.text); }
      if (e.type === 'content_block_delta') {
        const b = content[e.index], d = e.delta;
        if (d.type === 'text_delta') { b.text += d.text; emit(d.text); } else if (d.type === 'input_json_delta') args[e.index] += d.partial_json;
        else if (d.type === 'thinking_delta') b.thinking += d.thinking; else if (d.type === 'signature_delta') b.signature = (b.signature || '') + d.signature;
      }
      if (e.type === 'content_block_stop' && content[e.index]?.type === 'tool_use' && args[e.index]) { try { content[e.index].input = JSON.parse(args[e.index]); } catch { return { status: 502, json: { error: 'the provider sent an incomplete tool call' } }; } }
      if (e.type === 'message_delta') stop = e.delta.stop_reason || stop;
      if (e.type === 'message_stop') return { status: 200, json: { role: 'assistant', content: content.filter((c) => c && (c.type !== 'text' || c.text)), stop_reason: stop } };
    }
    return { status: 502, json: { error: 'the reply was cut off' } };
  }
  let raw = '', finish = null; const calls = [], show = thinkFilter(emit);
  for await (const e of events(r.body)) {
    if (e.error) return { status: 502, json: { error: e.error.message || 'the provider stopped' } };
    const c = e.choices && e.choices[0]; if (!c) continue;
    if (c.delta?.content) { raw += c.delta.content; show(c.delta.content); }
    for (const t of c.delta?.tool_calls || []) {
      const k = t.index ?? calls.length, x = (calls[k] = calls[k] || { function: { name: '', arguments: '' } });
      if (t.id) x.id = t.id; if (t.extra_content) x.extra_content = t.extra_content;
      if (t.function?.name) x.function.name = t.function.name; if (t.function?.arguments) x.function.arguments += t.function.arguments;
    }
    finish = c.finish_reason || finish;
  }
  show('', true);
  if (!finish && !raw && !calls.length) return { status: 502, json: { error: 'the reply was cut off' } };
  return { status: 200, json: fromOpenAI({ choices: [{ finish_reason: finish, message: { content: raw, tool_calls: calls.filter(Boolean) } }] }) };
}

/** Is a local service such as Ollama answering? Cached briefly so the health check stays cheap. */
let probe = { t: 0, ok: false };
export async function reachable(provider, fetchImpl = fetch) {
  if (provider.id !== 'ollama') return true;
  if (Date.now() - probe.t < 30e3) return probe.ok;
  let ok = false;
  try { const r = await fetchImpl(`${provider.base}/models`, { signal: AbortSignal.timeout(1500) }); ok = r.ok; } catch { ok = false; }
  probe = { t: Date.now(), ok };
  return ok;
}
