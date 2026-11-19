/*
 * Stella assistant. The browser never holds an AI key: messages go to
 * POST /api/chat on the STELLA server, which owns the key and the tools.
 * If the server or key is missing we say so; we never fake a reply.
 */
import { $, h, setChildren } from './dom.js';

const PROMPTS = [
  'What chords should I learn first?',
  'Explain the G, C, D progression',
  'Plan a 15 minute practice session',
  'Suggest an easy folk song to learn',
  'What is the difference between major and minor?'
];

export function initAssistant(ctx) {
  const log = $('#chatLog'); const form = $('#chatForm'); const input = $('#chatInput');
  const send = $('#chatSend'); const pill = $('#assistantStatus');
  const history = []; let busy = false;

  /* ---------- availability ---------- */
  function availability() {
    if (!ctx.cfg?.reachable) return { ok: false, label: 'Server offline', why: 'The STELLA server is not reachable. Start it with “npm start” and reload.' };
    if (!ctx.cfg.ai) return { ok: false, label: 'Not configured', why: 'The assistant needs an AI key on the server. Add a free GEMINI_API_KEY (from Google AI Studio) to your environment and restart. Everything else in STELLA works without it.' };
    if (ctx.cfg.supabase && ctx.isGuest) return { ok: false, label: 'Sign in to chat', why: 'The assistant is available to signed-in accounts. Create an account or log in to use it.' };
    return { ok: true, label: 'Ready', why: '' };
  }
  function paint() {
    const a = availability();
    pill.textContent = a.label; pill.className = `status-pill ${a.ok ? 'ok' : 'off'}`;
    input.disabled = !a.ok || busy; send.disabled = !a.ok || busy;
    input.placeholder = a.ok ? 'Ask about a chord, a song, or what to practise next…' : a.label;
    if (!log.children.length) {
      bubble('stella', a.ok
        ? `Hi ${(ctx.profile?.display_name || '').split(' ')[0] || 'there'}, I’m Stella. Ask me about chords, progressions, theory, or what to practise next. I can look up songs in the STELLA catalog and find song details, but I can’t browse the web and I won’t reproduce copyrighted lyrics or full chord charts.`
        : `Stella isn’t available right now. ${a.why}`, a.ok ? '' : 'error');
    }
    setChildren($('#promptRow'), a.ok ? PROMPTS.map((p) => h('button', { type: 'button', onClick: () => ask(p) }, p)) : []);
    const note = $('#assistantPrivacy');
    if (note) {
      note.hidden = !a.ok;
      note.textContent = ctx.cfg?.aiProvider === 'gemini'
        ? 'Your messages are sent to Google’s Gemini API. On Google’s free tier they may be used to improve Google products, so please don’t share personal details.'
        : 'Your messages are sent to the AI provider configured by this server. Please don’t share personal details.';
    }
  }

  /* ---------- rendering (text only; never innerHTML) ---------- */
  function inline(text) {
    const out = []; const re = /\*\*([^*]+)\*\*|(https?:\/\/[^\s)]+)/g; let last = 0; let m;
    while ((m = re.exec(text))) {
      if (m.index > last) out.push(text.slice(last, m.index));
      out.push(m[1] ? h('strong', {}, m[1]) : h('a', { href: m[2], target: '_blank', rel: 'noopener noreferrer' }, m[2]));
      last = m.index + m[0].length;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
  }
  function rich(text) {
    const nodes = []; let list = null;
    for (const raw of String(text).split('\n')) {
      const line = raw.trim();
      const item = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
      if (item) { if (!list) { list = h('ul'); nodes.push(list); } list.append(h('li', {}, inline(item[1]))); continue; }
      list = null;
      if (line) nodes.push(h('div', {}, inline(line)));
    }
    return nodes;
  }
  function bubble(kind, text, extra = '') {
    const el = h('div', { class: `chat-bubble ${kind}${extra ? ` ${extra}` : ''}` }, kind === 'stella' ? rich(text) : text);
    log.append(el); log.scrollTop = log.scrollHeight; return el;
  }

  /* ---------- sending ---------- */
  async function ask(text) {
    const message = String(text || '').trim();
    const a = availability();
    ctx.goto('assistant');
    if (!a.ok) { bubble('error', a.why, 'error'); return; }
    if (!message || busy) return;
    busy = true; paint(); input.value = '';
    bubble('user', message); history.push({ role: 'user', content: message });
    const pending = bubble('stella', 'Thinking…', 'pending'); pending.classList.add('pending');
    try {
      const headers = { 'Content-Type': 'application/json' };
      const token = await ctx.accessToken();
      if (token) headers.Authorization = `Bearer ${token}`;
      const song = window.STELLA.getCurrentSong();
      const res = await fetch('/api/chat', {
        method: 'POST', headers, signal: AbortSignal.timeout(60000),
        body: JSON.stringify({ messages: history.slice(-10), context: { instrument: ctx.instrument.name, level: ctx.level, currentSong: song ? { title: song.title, chords: song.chords.map((c) => (typeof c === 'string' ? c : c.name)) } : null, weakChords: ctx.weakChords() } })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `The assistant answered with an error (${res.status}).`);
      history.push({ role: 'assistant', content: data.reply });
      bubble('stella', data.reply);
      pending.remove();
    } catch (error) {
      history.pop();
      pending.remove();
      bubble('error', error.name === 'TimeoutError' ? 'That took too long. Please try again.' : error.message, 'error');
    } finally { busy = false; paint(); input.focus(); }
  }

  form.addEventListener('submit', (e) => { e.preventDefault(); ask(input.value); });
  document.addEventListener('stella:signed-in', () => { setChildren(log); history.length = 0; paint(); });
  document.addEventListener('stella:signed-out', () => { setChildren(log); history.length = 0; });
  paint();
  return { ask, refresh: paint };
}
