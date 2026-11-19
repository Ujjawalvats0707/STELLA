/*
 * STELLA data layer. Two implementations of one interface:
 *   - supabaseStore: real accounts, rows protected by row-level security.
 *   - guestStore:    clearly-labelled, this-browser-only storage. Never
 *                    pretends to be an account.
 * Every method either resolves with real data or throws an Error with a
 * message safe to show the user. Nothing reports success it did not get.
 */

const SUPABASE_UMD = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js';
const GUEST_KEY = 'stella.guest.v1';
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
export const AUDIO_TYPES = ['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/ogg', 'audio/webm', 'audio/flac'];
export { MAX_AUDIO_BYTES };

/* ------------------------------------------------------------------ */
/* Backend discovery                                                    */
/* ------------------------------------------------------------------ */
export async function loadBackendConfig() {
  try {
    const res = await fetch('/api/config', { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const cfg = await res.json();
    return { reachable: true, supabase: Boolean(cfg.supabaseUrl && cfg.supabaseAnonKey), ...cfg };
  } catch (error) {
    return { reachable: false, supabase: false, ai: false, songSearch: false, error: error.message };
  }
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (window.supabase?.createClient) return resolve();
    const el = document.createElement('script');
    el.src = src; el.async = true;
    el.onload = () => resolve();
    el.onerror = () => reject(new Error('Could not load the Supabase client library. Check your internet connection.'));
    document.head.append(el);
  });
}

export async function createAuth(cfg) {
  await loadScript(SUPABASE_UMD);
  const client = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });
  const fail = (error) => { if (error) throw new Error(friendlyAuthError(error)); };
  return {
    client,
    async getSession() { const { data, error } = await client.auth.getSession(); fail(error); return data.session; },
    async signUp({ email, password, name }) {
      const { data, error } = await client.auth.signUp({ email, password, options: { data: { display_name: name }, emailRedirectTo: window.location.origin } });
      fail(error);
      return { session: data.session, needsConfirmation: !data.session };
    },
    async signIn({ email, password }) { const { data, error } = await client.auth.signInWithPassword({ email, password }); fail(error); return data.session; },
    async signOut() { const { error } = await client.auth.signOut(); fail(error); },
    async resetPassword(email) { const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin }); fail(error); },
    async updatePassword(password) { const { error } = await client.auth.updateUser({ password }); fail(error); },
    onChange(callback) { return client.auth.onAuthStateChange((event, session) => callback(event, session)); }
  };
}

function friendlyAuthError(error) {
  const msg = String(error?.message || error || 'Something went wrong.');
  if (/invalid login/i.test(msg)) return 'That email and password do not match.';
  if (/already registered|already been registered/i.test(msg)) return 'An account with that email already exists. Try logging in.';
  if (/email not confirmed/i.test(msg)) return 'Please confirm your email first. Check your inbox for the link.';
  if (/rate limit|too many/i.test(msg)) return 'Too many attempts. Please wait a minute and try again.';
  if (/password/i.test(msg) && /(short|least|weak)/i.test(msg)) return msg;
  if (/fetch|network/i.test(msg)) return 'Could not reach the account service. Check your connection.';
  return msg;
}

const dbError = (error, what) => new Error(`Could not ${what}. ${error?.message || ''}`.trim());

/* ------------------------------------------------------------------ */
/* Row ↔ song mapping shared by both stores                            */
/* ------------------------------------------------------------------ */
export function rowToSong(row) {
  const isSheet = row.kind === 'sheet';
  return {
    id: row.client_id || `user:${row.dbId || row.id}`,
    dbId: row.dbId || row.id,
    title: row.title, artist: row.artist || (isSheet ? 'Custom chord sheet' : 'My upload'),
    bpm: row.bpm || 92, tuning: 'Standard', kind: row.kind, category: isSheet ? 'Custom' : 'My upload', style: 'Strumming',
    chords: Array.isArray(row.chords) ? row.chords : [], notes: row.notes || '', sheetText: row.sheet_text || '',
    audio: row.audio_path || row.audio_name ? { path: row.audio_path || null, name: row.audio_name || '', type: row.audio_type || '', size: row.audio_size || 0 } : null,
    source: { type: 'user', label: isSheet ? 'Your chord sheet' : 'Your upload', note: 'Added by you. Only you can see it.' },
    createdAt: row.created_at
  };
}
export function songToRow(song) {
  return {
    client_id: song.clientId || (song.kind === 'sheet' ? song.id : null), kind: song.kind === 'upload' ? 'upload' : 'sheet',
    title: String(song.title || 'Untitled').slice(0, 120), artist: String(song.artist || '').slice(0, 120),
    bpm: Math.min(300, Math.max(30, Math.round(Number(song.bpm) || 92))), notes: String(song.notes || '').slice(0, 5000),
    sheet_text: String(song.sheetText || '').slice(0, 20000), chords: song.chords || []
  };
}
const safeName = (name) => String(name || 'audio').replace(/[^\w.\-]+/g, '_').slice(-80);

/* ------------------------------------------------------------------ */
/* Supabase store                                                       */
/* ------------------------------------------------------------------ */
export function createSupabaseStore(client, user) {
  const uid = user.id;
  const own = (table) => client.from(table);

  return {
    mode: 'supabase',
    user: { id: uid, email: user.email, guest: false, name: user.user_metadata?.display_name || user.email?.split('@')[0] || 'Musician' },

    profile: {
      async get() {
        const { data, error } = await own('profiles').select('*').eq('id', uid).maybeSingle();
        if (error) throw dbError(error, 'load your profile');
        if (data) return data;
        // Trigger normally creates the row; create it here if schema.sql was applied after signup.
        const fresh = { id: uid, display_name: user.user_metadata?.display_name || user.email?.split('@')[0] || '' };
        const created = await own('profiles').upsert(fresh).select().single();
        if (created.error) throw dbError(created.error, 'create your profile');
        return created.data;
      },
      async update(patch) {
        const { data, error } = await own('profiles').update(patch).eq('id', uid).select().single();
        if (error) throw dbError(error, 'save your profile');
        return data;
      }
    },

    favorites: {
      async list() {
        const { data, error } = await own('favorites').select('song_id, song, created_at').order('created_at', { ascending: false });
        if (error) throw dbError(error, 'load favourites');
        return data;
      },
      async add(song) {
        const { error } = await own('favorites').upsert({ user_id: uid, song_id: song.id, song: snapshot(song) });
        if (error) throw dbError(error, 'save this favourite');
      },
      async remove(songId) {
        const { error } = await own('favorites').delete().eq('user_id', uid).eq('song_id', songId);
        if (error) throw dbError(error, 'remove this favourite');
      }
    },

    sessions: {
      async add(row) {
        const { error } = await own('practice_sessions').insert({ ...row, user_id: uid });
        if (error) throw dbError(error, 'save your practice session');
      },
      async recent(limit = 30) {
        const { data, error } = await own('practice_sessions').select('*').order('created_at', { ascending: false }).limit(limit);
        if (error) throw dbError(error, 'load practice history');
        return data;
      }
    },

    progress: {
      async list() {
        const { data, error } = await own('song_progress').select('*').order('last_practiced', { ascending: false });
        if (error) throw dbError(error, 'load progress');
        return data;
      },
      async upsert(row) {
        const { error } = await own('song_progress').upsert({ ...row, user_id: uid });
        if (error) throw dbError(error, 'save your progress');
      }
    },

    lessons: {
      async list() {
        const { data, error } = await own('completed_lessons').select('*').order('completed_at', { ascending: false });
        if (error) throw dbError(error, 'load completed lessons');
        return data;
      },
      async add(row) {
        const { error } = await own('completed_lessons').upsert({ ...row, user_id: uid });
        if (error) throw dbError(error, 'save the completed lesson');
      }
    },

    songs: {
      async list() {
        const { data, error } = await own('user_songs').select('*').order('created_at', { ascending: false });
        if (error) throw dbError(error, 'load your songs');
        return data.map(rowToSong);
      },
      /** Insert a new song, or update one that already has a dbId. Uploads the audio first and cleans up if the row fails. */
      async save(song, file) {
        const row = { ...songToRow(song), user_id: uid };
        let path = null;
        if (file) {
          assertAudio(file);
          path = `${uid}/${crypto.randomUUID()}-${safeName(file.name)}`;
          const up = await client.storage.from('user-audio').upload(path, file, { contentType: file.type || 'audio/mpeg', upsert: false });
          if (up.error) throw dbError(up.error, 'upload the audio file');
          Object.assign(row, { audio_path: path, audio_name: file.name, audio_type: file.type, audio_size: file.size });
        }
        const q = song.dbId ? own('user_songs').update(row).eq('id', song.dbId) : (row.client_id ? own('user_songs').upsert(row, { onConflict: 'user_id,client_id' }) : own('user_songs').insert(row));
        const { data, error } = await q.select().single();
        if (error) {
          if (path) await client.storage.from('user-audio').remove([path]);
          throw dbError(error, 'save this song');
        }
        return rowToSong(data);
      },
      async remove(song) {
        if (song.audio?.path) await client.storage.from('user-audio').remove([song.audio.path]);
        const q = song.dbId ? own('user_songs').delete().eq('id', song.dbId) : own('user_songs').delete().eq('user_id', uid).eq('client_id', song.id);
        const { error } = await q;
        if (error) throw dbError(error, 'delete this song');
      },
      async audioUrl(song) {
        if (!song.audio?.path) return null;
        const { data, error } = await client.storage.from('user-audio').createSignedUrl(song.audio.path, 3600);
        if (error) throw dbError(error, 'open the audio file');
        return data.signedUrl;
      }
    },

    async wipeLocalOnly() { /* nothing cached outside the browser session */ }
  };
}

/* ------------------------------------------------------------------ */
/* Guest store (this browser only)                                      */
/* ------------------------------------------------------------------ */
export function createGuestStore() {
  const read = () => {
    try { return JSON.parse(localStorage.getItem(GUEST_KEY)) || {}; } catch { return {}; }
  };
  const db = read();
  db.profile ||= { display_name: 'Guest', instrument: 'guitar', level: 'beginner', onboarded: false, last_session: null, stats: {}, chord_stats: {} };
  db.favorites ||= []; db.sessions ||= []; db.progress ||= {}; db.lessons ||= {}; db.songs ||= [];
  const persist = () => {
    try { localStorage.setItem(GUEST_KEY, JSON.stringify(db)); }
    catch (error) { throw new Error('This browser blocked local storage, so changes cannot be saved.'); }
  };
  const blobs = new Map(); // dbId → object URL, memory only: guest audio never persists

  return {
    mode: 'guest',
    user: { id: 'guest', email: null, guest: true, name: db.profile.display_name || 'Guest' },
    profile: {
      async get() { return { ...db.profile }; },
      async update(patch) { Object.assign(db.profile, patch); persist(); return { ...db.profile }; }
    },
    favorites: {
      async list() { return [...db.favorites]; },
      async add(song) { db.favorites = [{ song_id: song.id, song: snapshot(song), created_at: new Date().toISOString() }, ...db.favorites.filter((f) => f.song_id !== song.id)]; persist(); },
      async remove(songId) { db.favorites = db.favorites.filter((f) => f.song_id !== songId); persist(); }
    },
    sessions: {
      async add(row) { db.sessions = [{ ...row, id: crypto.randomUUID(), created_at: new Date().toISOString() }, ...db.sessions].slice(0, 300); persist(); },
      async recent(limit = 30) { return db.sessions.slice(0, limit); }
    },
    progress: {
      async list() { return Object.values(db.progress).sort((a, b) => String(b.last_practiced).localeCompare(String(a.last_practiced))); },
      async upsert(row) { db.progress[row.song_id] = { ...row }; persist(); }
    },
    lessons: {
      async list() { return Object.values(db.lessons); },
      async add(row) { db.lessons[row.song_id] = { ...row, completed_at: new Date().toISOString() }; persist(); }
    },
    songs: {
      async list() { return db.songs.map((row) => { const s = rowToSong(row); if (s.audio) s.audio.sessionOnly = true; return s; }); },
      async save(song, file) {
        if (file) assertAudio(file);
        const base = songToRow(song);
        const existing = db.songs.find((r) => (song.dbId && r.id === song.dbId) || (base.client_id && r.client_id === base.client_id));
        const row = { ...(existing || { id: crypto.randomUUID(), created_at: new Date().toISOString() }), ...base };
        if (file) { Object.assign(row, { audio_name: file.name, audio_type: file.type, audio_size: file.size }); if (blobs.has(row.id)) URL.revokeObjectURL(blobs.get(row.id)); blobs.set(row.id, URL.createObjectURL(file)); }
        db.songs = [row, ...db.songs.filter((r) => r.id !== row.id)];
        persist();
        const mapped = rowToSong({ ...row, dbId: row.id });
        if (mapped.audio) mapped.audio.sessionOnly = true;
        return mapped;
      },
      async remove(song) {
        const id = song.dbId;
        if (blobs.has(id)) { URL.revokeObjectURL(blobs.get(id)); blobs.delete(id); }
        db.songs = db.songs.filter((r) => r.id !== id && r.client_id !== song.id);
        persist();
      },
      async audioUrl(song) { return blobs.get(song.dbId) || null; }
    },
    async wipeLocalOnly() { localStorage.removeItem(GUEST_KEY); }
  };
}

/* ------------------------------------------------------------------ */
function assertAudio(file) {
  if (file.size > MAX_AUDIO_BYTES) throw new Error(`That file is ${(file.size / 1048576).toFixed(1)} MB. The limit is ${MAX_AUDIO_BYTES / 1048576} MB.`);
  const typeOk = AUDIO_TYPES.includes(file.type) || /\.(mp3|wav|m4a|aac|ogg|oga|webm|flac)$/i.test(file.name);
  if (!typeOk) throw new Error('Please choose an audio file (MP3, WAV, M4A, AAC, OGG, WebM or FLAC).');
}
export { assertAudio };

/** Lightweight copy of a song, safe to store alongside a favourite. */
export function snapshot(song) {
  const { id, title, artist, bpm, tuning, category, style, kind, description, source, chords, sections, links, album, year } = song;
  return JSON.parse(JSON.stringify({ id, title, artist, bpm, tuning, category, style, kind, description, source, chords, sections, links, album, year }));
}
