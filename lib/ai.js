/*
 * Assistant provider adapters (Gemini or Anthropic) behind one function.
 * Tools are described once, neutrally: { name, description, params, required }.
 * Keys never leave the server. Errors are turned into messages safe to show.
 */
import { CONFIG } from './config.js';

const status = (message, code) => Object.assign(new Error(message), { status: code });

export const aiProvider = (() => {
  if (CONFIG.aiProvider === 'gemini') return CONFIG.geminiKey ? 'gemini' : null;
  if (CONFIG.aiProvider === 'anthropic') return CONFIG.anthropicKey ? 'anthropic' : null;
  if (CONFIG.geminiKey) return 'gemini';
  if (CONFIG.anthropicKey) return 'anthropic';
  return null;
})();
export const aiModel = aiProvider === 'gemini' ? CONFIG.geminiModel : aiProvider === 'anthropic' ? CONFIG.anthropicModel : null;
export const aiConfigured = Boolean(aiProvider);

const FALLBACK = 'I could not come up with an answer. Could you rephrase?';
const TOO_MANY = 'That took more lookups than I can do in one go. Try asking a narrower question.';

/** Run a conversation, letting the model call our tools. Returns { reply, toolsUsed }. */
export function runAssistant(args) {
  if (aiProvider === 'gemini') return geminiChat(args);
  if (aiProvider === 'anthropic') return anthropicChat(args);
  throw status('The assistant is not configured on this server.', 503);
}

/* ------------------------------------------------------------------ Gemini */
const geminiTools = (tools) => [{
  functionDeclarations: tools.map((t) => ({
    name: t.name, description: t.description,
    parameters: { type: 'OBJECT', properties: Object.fromEntries(Object.entries(t.params).map(([k, v]) => [k, { type: 'STRING', description: v.description }])), required: t.required }
  }))
}];

async function callGemini(body) {
  let res;
  try {
    res = await fetch(`${CONFIG.geminiBase}/v1beta/models/${CONFIG.geminiModel}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': CONFIG.geminiKey },
      body: JSON.stringify(body), signal: AbortSignal.timeout(45_000)
    });
  } catch (error) {
    console.error('[assistant] Gemini unreachable:', error.message);
    throw status('The assistant could not be reached. Please try again shortly.', 502);
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  const detail = data?.error?.message || `HTTP ${res.status}`;
  console.error(`[assistant] Gemini ${res.status}:`, detail);
  if (res.status === 429) throw status('The free assistant is at its usage limit for the moment. Please try again in a minute.', 429);
  if (res.status === 404) {
    throw status(`The model “${CONFIG.geminiModel}” was not found. Set GEMINI_MODEL on the server to a current model from Google AI Studio.`, 502);
  }
  if (res.status === 400 && /api key/i.test(detail)) throw status('The assistant’s API key was rejected. Check GEMINI_API_KEY on the server.', 502);
  if (res.status === 401 || res.status === 403) throw status('The assistant’s API key was rejected or lacks access. Check GEMINI_API_KEY on the server.', 502);
  throw status('The assistant is unavailable right now. Please try again shortly.', 502);
}

async function geminiChat({ system, messages, tools, runTool, maxTurns = 4 }) {
  const contents = messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
  const used = [];
  for (let turn = 0; turn < maxTurns; turn += 1) {
    const body = { systemInstruction: { parts: [{ text: system }] }, contents, generationConfig: { maxOutputTokens: 1500, temperature: 0.6 } };
    if (tools.length) body.tools = geminiTools(tools);
    const data = await callGemini(body);
    const candidate = data.candidates?.[0];
    if (!candidate) {
      if (data.promptFeedback?.blockReason) return { reply: 'I can’t help with that one. Try asking about chords, songs or practice.', toolsUsed: used };
      return { reply: FALLBACK, toolsUsed: used };
    }
    const parts = candidate.content?.parts || [];
    const calls = parts.filter((p) => p.functionCall);
    if (!calls.length) {
      const text = parts.filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('').trim();
      if (!text && candidate.finishReason === 'SAFETY') return { reply: 'I can’t help with that one. Try asking about chords, songs or practice.', toolsUsed: used };
      return { reply: text || FALLBACK, toolsUsed: used };
    }
    contents.push({ role: 'model', parts }); // keep parts verbatim (Gemini may attach thought signatures)
    const responses = [];
    for (const { functionCall } of calls) {
      used.push(functionCall.name);
      const out = await runTool(functionCall.name, functionCall.args || {});
      responses.push({ functionResponse: { name: functionCall.name, response: { result: out } } });
    }
    contents.push({ role: 'user', parts: responses });
  }
  return { reply: TOO_MANY, toolsUsed: used };
}

/* --------------------------------------------------------------- Anthropic */
const anthropicTools = (tools) => tools.map((t) => ({
  name: t.name, description: t.description,
  input_schema: { type: 'object', properties: t.params, required: t.required }
}));

async function callAnthropic(body) {
  let res;
  try {
    res = await fetch(`${CONFIG.anthropicBase}/v1/messages`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': CONFIG.anthropicKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(45_000)
    });
  } catch (error) {
    console.error('[assistant] Anthropic unreachable:', error.message);
    throw status('The assistant could not be reached. Please try again shortly.', 502);
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  console.error(`[assistant] Anthropic ${res.status}:`, data?.error?.message || '');
  if (res.status === 429) throw status('The assistant is busy. Please try again in a minute.', 429);
  if (res.status === 401) throw status('The assistant’s API key was rejected. Check ANTHROPIC_API_KEY on the server.', 502);
  if (res.status === 404) throw status(`The configured model “${CONFIG.anthropicModel}” was not found. Check ANTHROPIC_MODEL.`, 502);
  throw status('The assistant is unavailable right now. Please try again shortly.', 502);
}

async function anthropicChat({ system, messages, tools, runTool, maxTurns = 4 }) {
  const convo = [...messages]; const used = [];
  for (let turn = 0; turn < maxTurns; turn += 1) {
    const body = { model: CONFIG.anthropicModel, max_tokens: 800, system, messages: convo };
    if (tools.length) body.tools = anthropicTools(tools);
    const data = await callAnthropic(body);
    const toolUses = (data.content || []).filter((b) => b.type === 'tool_use');
    if (data.stop_reason !== 'tool_use' || !toolUses.length) {
      const reply = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
      return { reply: reply || FALLBACK, toolsUsed: used };
    }
    convo.push({ role: 'assistant', content: data.content });
    const results = [];
    for (const use of toolUses) {
      used.push(use.name);
      results.push({ type: 'tool_result', tool_use_id: use.id, content: JSON.stringify(await runTool(use.name, use.input)).slice(0, 6000) });
    }
    convo.push({ role: 'user', content: results });
  }
  return { reply: TOO_MANY, toolsUsed: used };
}
