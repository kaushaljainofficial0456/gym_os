// ============================================================
// THE AI'S TURNS -- one LLM call per member turn, through the shared
// adapter (services/intelligence/aiProvider.js chatRaw: same providers,
// same "paid AI must be allowed" gate).
//
// The prompt is Barbell's own (built per call by the backend). Here it only
// gains the phone protocol: answer as one small JSON object, which keeps the
// reply short and makes every action explicit. Actions are TOOLS run by the
// backend (/hooks/tools/:tool), which enforce consent: the model can ask to
// book a call back, but only the backend decides whether it is booked.
// ============================================================
import { chatRaw, parseJSON } from '../services/intelligence/aiProvider.js';

export const INTENTS = [
  'will_renew_now', 'will_renew_later', 'request_callback', 'ask_about_pricing', 'ask_about_membership',
  'request_owner_callback', 'not_interested', 'already_renewed', 'do_not_call', 'unclear_response',
  'will_pay', 'coming_back', 'wrong_number', 'other',
];

const LANG_NAME = { en: 'English', hi: 'Hindi', kn: 'Kannada', ta: 'Tamil', te: 'Telugu', mr: 'Marathi', bn: 'Bengali', gu: 'Gujarati', ml: 'Malayalam', pa: 'Punjabi' };

/** The system prompt: Barbell's agent prompt + the phone protocol. */
export function systemPrompt(session) {
  const tools = (session.tools || []).map((t) => {
    const props = Object.entries(t.parameters?.properties || {}).filter(([k]) => k !== 'followup_job')
      .map(([k, v]) => `${k} (${v.type}): ${v.description || ''}`).join('; ');
    return `- ${t.name}: ${t.description}${props ? ` Arguments: ${props}` : ''}`;
  }).join('\n');
  return `${session.prompt}

PHONE PROTOCOL (always):
Reply with ONE JSON object and nothing else:
{"say": "<what you say next>", "tool": null, "end": false, "intent": "<code>"}
- "say": at most two short sentences, in ${LANG_NAME[session.language] || 'the member\'s language'} unless the member speaks another language you may use. Plain words for speech: no lists, no symbols, no emojis.
- To act, set "tool": {"name": "<tool>", "args": {...}} and leave "say" empty. You will then get the tool's answer as a message starting with [tool] and reply again. Follow the tool's answer exactly; never claim something was booked or done unless the tool said so.
- "end": true only when your "say" is your goodbye.
- "intent": what the member wants so far, one of: ${INTENTS.join(', ')}.
Tools:
${tools || '- none'}`;
}

/** Run one turn. Returns { data: {say, tool, end, intent}, usage, model, ms }. */
export async function llmTurn({ provider, model, maxTokens, timeoutMs, messages, chat = chatRaw }) {
  const t0 = Date.now();
  const r = await chat(provider, messages, { json: true, maxTokens, timeoutMs, model, temperature: 0.3 });
  const parsed = parseJSON(r.content);
  if (!parsed || typeof parsed !== 'object') throw Object.assign(new Error('The model did not answer in JSON'), { code: 'bad_json', usage: r.usage });
  const tool = parsed.tool && typeof parsed.tool === 'object' && typeof parsed.tool.name === 'string' ? { name: parsed.tool.name, args: parsed.tool.args && typeof parsed.tool.args === 'object' ? parsed.tool.args : {} } : null;
  return {
    data: {
      say: typeof parsed.say === 'string' ? parsed.say.trim().slice(0, 400) : '',
      tool,
      end: parsed.end === true,
      intent: INTENTS.includes(parsed.intent) ? parsed.intent : null,
    },
    usage: r.usage || { input: null, output: null },
    model: r.model || model,
    ms: Date.now() - t0,
  };
}

/**
 * After the call: the structured result the backend expects (the same
 * fields ElevenLabs' post-call analysis fills: session.data_collection).
 */
export async function llmAnalyse({ provider, model, timeoutMs, session, transcript, chat = chatRaw }) {
  const fields = Object.entries(session.data_collection || {}).map(([k, d]) => `- ${k}: ${d}`).join('\n');
  const text = transcript.map((t) => `${t.role === 'agent' ? 'AI' : 'Member'}: ${t.text}`).join('\n').slice(-6000);
  const messages = [
    { role: 'system', content: `You review a finished phone call between a gym's AI assistant and a member. Reply with ONE JSON object with exactly these fields:\n${fields}\nUse only what was said. If something was not said, use an empty string (or false for booleans).` },
    { role: 'user', content: text || '(the member said nothing)' },
  ];
  const r = await chat(provider, messages, { json: true, maxTokens: 300, timeoutMs: Math.max(timeoutMs, 8000), model, temperature: 0 });
  return { data: parseJSON(r.content) || {}, usage: r.usage || { input: null, output: null } };
}
