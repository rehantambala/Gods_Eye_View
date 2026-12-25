// Sends one real request to the configured assistant and runs a full tool round trip.
// Usage: GEMINI_API_KEY=... npm run check:assistant     (or any provider settings from the README)
// It prints what was sent and received, so a provider's format can be confirmed before deployment.
import { resolveProvider, relay } from '../llm.mjs';

const p = resolveProvider();
if (!p) { console.error('No assistant configured. Set GEMINI_API_KEY (free) or another provider key.'); process.exit(2); }
if (p.problem) { console.error(`${p.label}: ${p.problem}.`); process.exit(2); }
console.log(`Provider ${p.label}, model ${p.model}, address ${p.base}`);
const tools = [{ name: 'run_command', description: 'Run one plain-English command in the globe, for example "track the ISS". Returns its reply.', input_schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } }];
const system = 'You operate a globe of satellites. Use run_command to carry out the request, then reply in one sentence.';
const messages = [{ role: 'user', content: 'Please keep an eye on the space station for me.' }];
const t0 = Date.now();
const first = await relay(p, { system, messages, tools });
console.log(`1. HTTP ${first.status} in ${Date.now() - t0} ms:`, JSON.stringify(first.json));
if (first.status !== 200) process.exit(1);
const use = first.json.content.find((c) => c.type === 'tool_use');
if (!use) { console.log('The model answered without calling the tool. The relay works; tool use was not exercised.'); process.exit(0); }
console.log(`   tool call: ${use.name}(${JSON.stringify(use.input)})${use.provider_extra ? ' with provider fields ' + Object.keys(use.provider_extra).join(', ') : ''}`);
messages.push({ role: 'assistant', content: first.json.content }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: use.id, content: JSON.stringify({ understood: true, reply: 'Tracking ISS (ZARYA): 421 km up over the Indian Ocean.' }) }] });
const t1 = Date.now();
const second = await relay(p, { system, messages, tools });
console.log(`2. HTTP ${second.status} in ${Date.now() - t1} ms:`, JSON.stringify(second.json));
const text = second.status === 200 && second.json.content.filter((c) => c.type === 'text').map((c) => c.text).join(' ').trim();
console.log(text ? `Round trip complete. Reply: ${text}` : 'The second step failed; see the response above.');
process.exit(text ? 0 : 1);
