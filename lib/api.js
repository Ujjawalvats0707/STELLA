/*
 * API handlers shared by server.js (local / any Node host) and the Vercel
 * functions in /api. Each takes Node-style (req, res). Nothing here assumes a
 * long-running process: caches and rate limits are in-memory and best-effort,
 * which is fine locally and only soft protection on serverless hosting.
 * The real protection for the AI key is that chat requires a signed-in user.
 */
import { CONFIG, supabaseConfigured } from './config.js';
import { aiConfigured, aiProvider, aiModel, runAssistant } from './ai.js';
import { CATALOG, searchCatalog } from '../public/stella/catalog.js';

/* ---------------------------------------------------------- helpers */
export function send(res, status, body, headers = {}) {
  const isObject = body !== null && typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(status, { ...(isObject ? { 'Content-Type': 'application/json; charset=utf-8' } : {}), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(isObject ? JSON.stringify(body) : body);
}

/** Works with a raw Node stream (local) and with Vercel's pre-parsed req.body. */
async function readJson(req, limit = 64 * 1024) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
    try { return JSON.parse(String(req.body)); } catch { throw Object.assign(new Error('Invalid JSON.'), { status: 400 }); }
  }
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('Request too large.'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw Object.assign(new Error('Invalid JSON.'), { status: 400 }); }
}

const buckets = new Map();
function rateLimited(key, max, windowMs = 60_000) {
  const now = Date.now();
  const hits = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  hits.push(now); buckets.set(key, hits);
  if (buckets.size > 5000) for (const [k, v] of buckets) if (!v.some((t) => now - t < windowMs)) buckets.delete(k);
  return hits.length > max;
}
const clientIp = (req) => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';
// Loopback is judged from the socket only (headers can be forged).
const isLoopback = (addr = '') => addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';

const tokenCache = new Map();
/** Verify a Supabase access token by asking Supabase itself. Returns the user id or null. */
async function verifySupabaseUser(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return null;
  const cached = tokenCache.get(token);
  if (cached && cached.expires > Date.now()) return cached.id;
  try {
    const res = await fetch(`${CONFIG.supabaseUrl}/auth/v1/user`, { headers: { apikey: CONFIG.supabaseAnonKey, Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const user = await res.json();
    if (!user?.id) return null;
    tokenCache.set(token, { id: user.id, expires: Date.now() + 60_000 });
    if (tokenCache.size > 500) tokenCache.clear();
    return user.id;
  } catch { return null; }
}

/* ---------------------------------------------------------- song metadata search (MusicBrainz) */
const searchCache = new Map();
let lastMusicBrainzCall = 0;

export async function searchSongMetadata(query) {
  if (!CONFIG.songSearch) return { disabled: true, results: [] };
  const q = String(query || '').trim().slice(0, 100);
  if (q.length < 2) return { results: [] };
  const key = q.toLowerCase();
  const hit = searchCache.get(key);
  if (hit && hit.expires > Date.now()) return { results: hit.results, cached: true };

  // MusicBrainz asks for ~1 request/second and an identifying User-Agent.
  const wait = Math.max(0, lastMusicBrainzCall + 1100 - Date.now());
  lastMusicBrainzCall = Date.now() + wait;
  if (wait) await new Promise((r) => setTimeout(r, wait));

  const res = await fetch(`https://musicbrainz.org/ws/2/recording?fmt=json&limit=15&query=${encodeURIComponent(q)}`, {
    headers: { 'User-Agent': `STELLA/1.1 ( ${CONFIG.contact || 'https://github.com/stella-app'} )`, Accept: 'application/json' },
    signal: AbortSignal.timeout(8000)
  });
  if (!res.ok) throw Object.assign(new Error(`Song search service answered ${res.status}.`), { status: 502 });
  const data = await res.json();
  const seen = new Set(); const results = [];
  for (const rec of data.recordings || []) {
    const artist = (rec['artist-credit'] || []).map((c) => c.name + (c.joinphrase || '')).join('').trim();
    const dedupe = `${rec.title}`.toLowerCase() + '|' + artist.toLowerCase();
    if (!rec.title || !artist || seen.has(dedupe)) continue;
    seen.add(dedupe);
    const release = (rec.releases || [])[0];
    results.push({ id: `mb:${rec.id}`, title: rec.title, artist, album: release?.title || '', year: (release?.date || rec['first-release-date'] || '').slice(0, 4), source: 'MusicBrainz' });
    if (results.length >= 10) break;
  }
  searchCache.set(key, { results, expires: Date.now() + 10 * 60_000 });
  if (searchCache.size > 300) searchCache.delete(searchCache.keys().next().value);
  return { results };
}

/* ---------------------------------------------------------- assistant */
const SYSTEM_PROMPT = `You are Stella, the music-learning assistant inside the STELLA practice app.

Be warm, practical and concise (usually under 200 words). Use short paragraphs and simple lists. Plain text with light **bold** is fine.

What you can do: explain chords, progressions and music theory; suggest practice routines and exercises; help the person decide what to learn next; find songs in the STELLA catalog; look up song metadata (title, artist, album, year).

Rules you must follow:
- You can only search with the tools you are given: the STELLA catalog and (when available) a song metadata lookup. You cannot browse the internet. Never claim you searched anywhere else, and never invent songs, links or chord sheets.
- Do not reproduce song lyrics or complete chord charts for copyrighted songs. You may talk about a song at a general level. For its chords, point the person to licensed or user-contributed sources such as Ultimate Guitar, Songsterr or Chordify, and mention that STELLA's song page links to them. Public-domain songs in the STELLA catalog are fine to discuss in detail.
- STELLA's live microphone checking recognises exactly these chords: C, G, D, A, E, Am, Em, Dm. When you recommend practice material, prefer these and say so if a suggestion goes beyond them.
- Live microphone practice is available for guitar only. For other instruments, give theory and practice advice without promising live feedback.
- If you are unsure, say so plainly.`;

const q = { query: { description: 'Title, artist, chord name or level, e.g. "Em" or "folk".' } };
const TOOLS = [
  { name: 'search_stella_songs', description: 'Search the STELLA catalog of public-domain songs and practice drills by title, artist or chord name. Returns id, title, artist, level, chords.', params: q, required: ['query'] },
  { name: 'search_song_metadata', description: 'Look up any recorded song\'s metadata (title, artist, album, year) via MusicBrainz. Returns NO lyrics or chords.', params: { query: { description: 'Song title and/or artist.' } }, required: ['query'] }
];

async function runTool(name, input) {
  if (name === 'search_stella_songs') {
    const matches = searchCatalog(input?.query).slice(0, 8);
    return matches.length
      ? matches.map((s) => ({ id: s.id, title: s.title, artist: s.artist, level: s.level || s.category, chords: [...new Set(s.chords)] }))
      : { note: 'No matching songs or drills in the STELLA catalog.', catalogSize: CATALOG.length };
  }
  if (name === 'search_song_metadata') {
    if (!CONFIG.songSearch) return { error: 'Song metadata search is disabled on this server.' };
    try { const { results } = await searchSongMetadata(input?.query); return results.length ? results : { note: 'No matches found.' }; }
    catch (error) { return { error: `Metadata search failed: ${error.message}` }; }
  }
  return { error: `Unknown tool ${name}` };
}

function sanitizeMessages(raw) {
  if (!Array.isArray(raw) || !raw.length) throw Object.assign(new Error('Send at least one message.'), { status: 400 });
  const msgs = raw.slice(-12).map((m) => ({ role: m?.role === 'assistant' ? 'assistant' : 'user', content: String(m?.content ?? '').slice(0, 2000) })).filter((m) => m.content.trim());
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') throw Object.assign(new Error('The last message must come from the user.'), { status: 400 });
  return msgs;
}

function contextLine(ctx = {}) {
  const clean = (v, n = 80) => String(v ?? '').replace(/[\r\n]+/g, ' ').slice(0, n);
  const parts = [];
  if (ctx.instrument) parts.push(`instrument: ${clean(ctx.instrument, 20)}`);
  if (ctx.level) parts.push(`level: ${clean(ctx.level, 20)}`);
  if (ctx.currentSong?.title) parts.push(`currently practising: "${clean(ctx.currentSong.title)}"${Array.isArray(ctx.currentSong.chords) ? ` (chords: ${clean([...new Set(ctx.currentSong.chords)].join(' '), 60)})` : ''}`);
  if (Array.isArray(ctx.weakChords) && ctx.weakChords.length) parts.push(`chords they miss most: ${clean(ctx.weakChords.join(', '), 40)}`);
  return parts.length ? `\n\nAbout the learner (from the app): ${parts.join('; ')}.` : '';
}

export async function handleChat(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' });
  if (!aiConfigured) return send(res, 503, { error: 'The assistant is not configured on this server. Add GEMINI_API_KEY (free) to the environment and restart.', code: 'AI_NOT_CONFIGURED' });

  // Who may spend the key? Signed-in users when Supabase is configured; otherwise only this machine.
  let who;
  if (supabaseConfigured) {
    who = await verifySupabaseUser(req);
    if (!who) return send(res, 401, { error: 'Sign in to chat with Stella.', code: 'AUTH_REQUIRED' });
  } else if (isLoopback(req.socket?.remoteAddress)) who = 'local';
  else return send(res, 403, { error: 'Configure Supabase auth before exposing the assistant beyond localhost.', code: 'AUTH_REQUIRED' });
  if (rateLimited(`chat:${who}`, 20)) return send(res, 429, { error: 'You are sending messages quickly. Give it a minute.' });

  try {
    const body = await readJson(req);
    const messages = sanitizeMessages(body.messages);
    const tools = CONFIG.songSearch ? TOOLS : TOOLS.filter((t) => t.name !== 'search_song_metadata');
    const { reply, toolsUsed } = await runAssistant({ system: SYSTEM_PROMPT + contextLine(body.context), messages, tools, runTool });
    return send(res, 200, { reply, toolsUsed });
  } catch (error) {
    if (!error.status) console.error('[chat]', error);
    return send(res, error.status || 500, { error: error.status ? error.message : 'Something went wrong on the server.' });
  }
}

export function handleConfig(req, res) {
  return send(res, 200, { supabaseUrl: CONFIG.supabaseUrl || null, supabaseAnonKey: CONFIG.supabaseAnonKey || null, ai: aiConfigured, aiProvider, songSearch: CONFIG.songSearch });
}

export function handleHealth(req, res) {
  return send(res, 200, { ok: true, supabase: supabaseConfigured, ai: aiConfigured, aiProvider, aiModel, songSearch: CONFIG.songSearch });
}

export async function handleSongSearch(req, res) {
  if (rateLimited(`search:${clientIp(req)}`, 40)) return send(res, 429, { error: 'Searching too quickly. Please wait a moment.' });
  try {
    const url = new URL(req.url, 'http://localhost');
    return send(res, 200, await searchSongMetadata(url.searchParams.get('q')));
  } catch (error) { return send(res, error.status || 502, { error: 'Song search is unavailable right now.', detail: error.message }); }
}
