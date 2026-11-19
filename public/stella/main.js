/*
 * STELLA shell: decides what the person sees (auth → onboarding → app),
 * owns the signed-in data, and listens to the practice controller (app.js)
 * through `stella:*` events. It never touches audioEngine.js or the visualizer.
 */
import { loadBackendConfig, createAuth, createSupabaseStore, createGuestStore, snapshot } from './store.js';
import { INSTRUMENTS, DEFAULT_INSTRUMENT, LEVELS, EXERCISES, selectableInstruments, sectionSong } from './catalog.js';
import { $, $$, h, setChildren, initials, timeAgo, formatMinutes, debounce } from './dom.js';
import { initSongs } from './songs.js';
import { initUploads } from './uploads.js';
import { initAssistant } from './assistant.js';

const PASSES_TO_COMPLETE = 5; // a song is "learned" once you have verified 5 passes' worth of its chords
const A = () => window.STELLA;

/* ------------------------------------------------------------------ state */
const S = {
  cfg: null, auth: null, store: null, entering: false,
  profile: null, favorites: new Map(), progress: new Map(), lessons: new Set(), sessions: [], userSongs: [],
  unsynced: [], lastSavedSession: 0
};
const view = (name) => { document.body.dataset.view = name; if (name === 'app') requestAnimationFrame(() => window.dispatchEvent(new Event('resize'))); };
const toast = (msg, type = 'info') => A()?.showToast?.(msg, type);
const levelIndex = (id) => Math.max(0, LEVELS.findIndex((l) => l.id === id));
const instrument = () => INSTRUMENTS[S.profile?.instrument] || INSTRUMENTS[DEFAULT_INSTRUMENT];

function say(el, text, kind = '') { el.textContent = text || ''; el.className = `auth-message${kind ? ` ${kind}` : ''}`; }
async function guarded(button, fn) {
  button.disabled = true;
  try { return await fn(); } finally { button.disabled = false; }
}

/* ------------------------------------------------------------------ context shared with modules */
const ctx = {
  get cfg() { return S.cfg; }, get store() { return S.store; }, get profile() { return S.profile; },
  get instrument() { return instrument(); }, get level() { return S.profile?.level || 'beginner'; },
  get userSongs() { return S.userSongs; }, get isGuest() { return S.store?.mode === 'guest'; },
  toast, goto: (panel) => A().showPanel(panel),
  isFavorite: (id) => S.favorites.has(id),
  async toggleFavorite(song) {
    const adding = !S.favorites.has(song.id);
    try {
      if (adding) await S.store.favorites.add(song); else await S.store.favorites.remove(song.id);
    } catch (error) { toast(error.message, 'error'); return S.favorites.has(song.id); }
    if (adding) S.favorites.set(song.id, snapshot(song)); else S.favorites.delete(song.id);
    A().hydrate({ favorites: [...S.favorites.keys()] });
    renderDashboard();
    document.dispatchEvent(new CustomEvent('stella:favorites-synced'));
    toast(adding ? `Added “${song.title}” to favourites` : `Removed “${song.title}”`, adding ? 'success' : 'info');
    return adding;
  },
  startSong(song, opts = {}) {
    if (!Array.isArray(song?.chords) || !song.chords.length) { toast('This song has no chord progression to practise yet.', 'error'); return false; }
    return A().loadSong(song, opts);
  },
  async refreshUserSongs() {
    const before = S.userSongs.map((x) => x.id);
    S.userSongs = await S.store.songs.list();
    before.filter((id) => !S.userSongs.some((x) => x.id === id)).forEach((id) => A().unregisterSong(id));
    hydrateApp();
    document.dispatchEvent(new CustomEvent('stella:user-songs-changed'));
    renderDashboard();
  },
  async accessToken() {
    if (!S.auth) return null;
    const { data } = await S.auth.client.auth.getSession();
    return data.session?.access_token || null;
  },
  weakChords: () => weakChordList().slice(0, 3).map((w) => w.chord),
  resolveSong
};

function resolveSong(id) {
  if (typeof id === 'string' && id.includes('#')) { // "songId#2" = one section of a song
    const [base, index] = id.split('#');
    const parent = resolveSong(base);
    return parent ? sectionSong(parent, Number(index)) : null;
  }
  return A()?.findSong(id) || S.favorites.get(id) || S.userSongs.find((s) => s.id === id) || null;
}

/* ================================================================== BOOT */
function appReady() {
  return new Promise((resolve) => {
    if (window.STELLA?.state?.ready) return resolve();
    document.addEventListener('stella:app-ready', () => resolve(), { once: true });
    setTimeout(resolve, 8000);
  });
}

async function boot() {
  await appReady();
  if (!window.STELLA) {
    $('#bootScreen').append(h('p', { class: 'auth-message error' }, 'STELLA could not start. Open the browser console for details.'));
    return;
  }
  wireAuth();
  wireOnboarding();
  wireShell();
  S.cfg = await loadBackendConfig();
  describeBackend();

  if (S.cfg.supabase) {
    try {
      S.auth = await createAuth(S.cfg);
      S.auth.onChange((event, session) => setTimeout(() => onAuthEvent(event, session), 0));
      const session = await S.auth.getSession();
      if (session && !location.hash.includes('type=recovery')) return enterAccount(session.user);
    } catch (error) {
      showBanner(`Accounts are unavailable: ${error.message}`, 'error');
      S.auth = null;
    }
  }
  setAuthEnabled(Boolean(S.auth));
  view('auth');
}

function describeBackend() {
  if (!S.cfg.reachable) showBanner('The STELLA server is not reachable, so accounts, the assistant and song search are offline. Start it with “npm start”, then reload. You can still explore as a guest.', 'error');
  else if (!S.cfg.supabase) showBanner('Accounts are not configured yet. Add SUPABASE_URL and SUPABASE_ANON_KEY to your .env file (see README) and restart the server. Until then you can continue as a guest.');
}
function showBanner(text, kind = '') { const b = $('#backendBanner'); b.hidden = false; b.className = `banner ${kind}`; b.textContent = text; }
function setAuthEnabled(on) {
  ['#loginSubmit', '#signupSubmit', '#forgotButton'].forEach((s) => { $(s).disabled = !on; });
}

/* ================================================================== AUTH */
function wireAuth() {
  const tabs = { login: $('#tabLogin'), signup: $('#tabSignup') };
  const forms = { login: $('#loginForm'), signup: $('#signupForm') };
  const msg = $('#authMessage');
  const select = (name) => {
    Object.entries(tabs).forEach(([k, t]) => t.setAttribute('aria-selected', String(k === name)));
    Object.entries(forms).forEach(([k, f]) => { f.hidden = k !== name; });
    $('#resetForm').hidden = true; $('.auth-tabs').hidden = false; say(msg, '');
  };
  tabs.login.addEventListener('click', () => select('login'));
  tabs.signup.addEventListener('click', () => select('signup'));
  ctx.showSignup = () => { select('signup'); view('auth'); };

  const validEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

  forms.login.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('#loginEmail').value.trim(); const password = $('#loginPassword').value;
    if (!validEmail(email)) return say(msg, 'Enter a valid email address.', 'error');
    if (!password) return say(msg, 'Enter your password.', 'error');
    await guarded($('#loginSubmit'), async () => {
      say(msg, 'Logging in…');
      try { const session = await S.auth.signIn({ email, password }); $('#loginPassword').value = ''; await enterAccount(session.user); }
      catch (error) { say(msg, error.message, 'error'); }
    });
  });

  forms.signup.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#signupName').value.trim(); const email = $('#signupEmail').value.trim(); const password = $('#signupPassword').value;
    if (!name) return say(msg, 'Tell us what to call you.', 'error');
    if (!validEmail(email)) return say(msg, 'Enter a valid email address.', 'error');
    if (password.length < 8) return say(msg, 'Use at least 8 characters for your password.', 'error');
    await guarded($('#signupSubmit'), async () => {
      say(msg, 'Creating your account…');
      try {
        const { session, needsConfirmation } = await S.auth.signUp({ email, password, name });
        $('#signupPassword').value = '';
        if (needsConfirmation) { select('login'); $('#loginEmail').value = email; say(msg, 'Almost there. Check your email for a confirmation link, then log in.', 'ok'); }
        else await enterAccount(session.user);
      } catch (error) { say(msg, error.message, 'error'); }
    });
  });

  $('#forgotButton').addEventListener('click', async () => {
    const email = $('#loginEmail').value.trim();
    if (!validEmail(email)) return say(msg, 'Type your email above first, then press “Forgot your password?”.', 'error');
    await guarded($('#forgotButton'), async () => {
      try { await S.auth.resetPassword(email); say(msg, 'If that email has an account, a reset link is on its way.', 'ok'); }
      catch (error) { say(msg, error.message, 'error'); }
    });
  });

  $('#resetForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const password = $('#resetPassword').value;
    if (password.length < 8) return say(msg, 'Use at least 8 characters.', 'error');
    try {
      await S.auth.updatePassword(password);
      history.replaceState(null, '', location.pathname);
      const session = await S.auth.getSession();
      say(msg, 'Password updated.', 'ok');
      if (session) await enterAccount(session.user);
    } catch (error) { say(msg, error.message, 'error'); }
  });

  $('#guestButton').addEventListener('click', () => enterGuest());
}

function onAuthEvent(event, session) {
  if (event === 'PASSWORD_RECOVERY') {
    $$('#loginForm, #signupForm').forEach((f) => { f.hidden = true; });
    $('.auth-tabs').hidden = true; $('#resetForm').hidden = false; view('auth');
  } else if (event === 'SIGNED_OUT' && S.store?.mode === 'supabase' && !S.leaving) {
    exitToAuth('You were signed out.');
  } else if (event === 'SIGNED_IN' && session?.user && !S.store && !S.entering && $('#resetForm').hidden) {
    enterAccount(session.user);
  }
}

/* ================================================================== ENTER / EXIT */
async function enterAccount(user) {
  if (S.entering) return;
  S.entering = true;
  try {
    S.store = createSupabaseStore(S.auth.client, user);
    await loadAll();
  } catch (error) {
    S.store = null;
    view('auth'); setAuthEnabled(true);
    $('#backendBanner').hidden = false; $('#backendBanner').className = 'banner error';
    setChildren($('#backendBanner'), `You are signed in, but your data could not be loaded: ${error.message} If this is a new project, run supabase/schema.sql in your Supabase SQL editor. `,
      h('button', { class: 'link-btn', type: 'button', onClick: () => { S.entering = false; enterAccount(user); } }, 'Try again'));
    return;
  } finally { S.entering = false; }
  proceed();
}

async function enterGuest() {
  S.store = createGuestStore();
  try { await loadAll(); } catch (error) { S.store = null; return say($('#authMessage'), error.message, 'error'); }
  proceed();
}

async function loadAll() {
  const st = S.store;
  const [profile, favs, progress, lessons, sessions, songs] = await Promise.all([
    st.profile.get(), st.favorites.list(), st.progress.list(), st.lessons.list(), st.sessions.recent(60), st.songs.list()
  ]);
  S.profile = profile;
  S.favorites = new Map(favs.map((f) => [f.song_id, f.song]));
  S.progress = new Map(progress.map((p) => [p.song_id, p]));
  S.lessons = new Set(lessons.map((l) => l.song_id));
  S.sessions = sessions; S.userSongs = songs;
}

function proceed() {
  hydrateApp();
  tracker.reset();
  paintIdentity();
  if (!S.profile.onboarded) return startOnboarding();
  enterShell();
}

function enterShell() {
  applyInstrument();
  view('app');
  A().showPanel('dashboard');
  renderDashboard();
  fillProfile();
  resumeLastSession();
  document.dispatchEvent(new CustomEvent('stella:signed-in'));
}

async function exitToAuth(message = '') {
  S.leaving = true;
  await tracker.flush('logout');
  try { if (A().state.microphoneConnected) await A().connectMicrophone(); } catch { /* mic already off */ }
  const wasGuest = S.store?.mode === 'guest';
  try { if (!wasGuest && S.auth) await S.auth.signOut(); } catch (error) { toast(error.message, 'error'); }
  const registered = [...S.userSongs, ...S.favorites.values()];
  S.store = null; S.profile = null; S.favorites = new Map(); S.progress = new Map(); S.lessons = new Set(); S.sessions = []; S.userSongs = []; S.unsynced = [];
  A().showPanel('dashboard');
  registered.forEach((s) => A().unregisterSong(s.id));
  A().hydrate({ favorites: [], customSongs: [], recentlyPlayed: [], stats: {} });
  document.dispatchEvent(new CustomEvent('stella:signed-out'));
  S.leaving = false;
  setAuthEnabled(Boolean(S.auth));
  say($('#authMessage'), message);
  view('auth');
}

/** Push account data into the practice controller (favourites, custom sheets, recents, lifetime stats). */
function hydrateApp() {
  const registry = [...S.userSongs, ...[...S.favorites.values()].filter((s) => s.kind !== 'catalog' && Array.isArray(s.chords) && s.chords.length)];
  A().registerSongs(registry);
  const customSongs = S.userSongs.filter((s) => s.kind === 'sheet').map((s) => ({ id: s.id, title: s.title, artist: s.artist, bpm: s.bpm, tuning: 'Standard', category: 'Custom', style: 'Strumming', chords: s.chords }));
  const recent = [...new Set(S.sessions.map((x) => x.song_id))];
  A().hydrate({ favorites: [...S.favorites.keys()], customSongs, recentlyPlayed: recent, stats: S.profile.stats || {} });
}

/* ================================================================== ONBOARDING */
const onboard = { step: 1, instrument: DEFAULT_INSTRUMENT, level: 'beginner' };

function wireOnboarding() {
  const build = (container, items, key, fmt) => {
    setChildren(container, items.map((item) => {
      const f = fmt(item);
      const b = h('button', { type: 'button', class: 'choice', role: 'radio', 'aria-checked': String(onboard[key] === item.id), data: { id: item.id }, disabled: f.disabled, onClick: () => {
        onboard[key] = item.id; $$('.choice', container).forEach((c) => c.setAttribute('aria-checked', String(c.dataset.id === item.id)));
      } }, ...f.body);
      return b;
    }));
  };
  build($('#instrumentGrid'), Object.values(INSTRUMENTS), 'instrument', (i) => ({
    disabled: i.status === 'future',
    body: [h('span', { class: 'glyph' }, i.glyph), h('b', {}, i.name),
      h('span', { class: `badge ${i.status === 'available' ? 'ok' : ''}` }, i.status === 'available' ? 'Full support' : i.status === 'preview' ? 'Sheets & practice' : 'Coming later'),
      h('small', {}, i.tagline)]
  }));
  build($('#levelGrid'), LEVELS, 'level', (l) => ({ body: [h('b', {}, l.name), h('small', {}, l.blurb)] }));

  $('#onboardNext').addEventListener('click', async () => {
    const msg = $('#onboardMessage');
    if (onboard.step === 1) { onboard.step = 2; paintOnboard(); return; }
    await guarded($('#onboardNext'), async () => {
      try {
        S.profile = await S.store.profile.update({ instrument: onboard.instrument, level: onboard.level, onboarded: true });
        say(msg, ''); enterShell();
      } catch (error) { say(msg, error.message, 'error'); }
    });
  });
  $('#onboardBack').addEventListener('click', () => { onboard.step = 1; paintOnboard(); });
}
function startOnboarding() {
  onboard.step = 1; onboard.instrument = S.profile.instrument || DEFAULT_INSTRUMENT; onboard.level = S.profile.level || 'beginner';
  $$('#instrumentGrid .choice').forEach((c) => c.setAttribute('aria-checked', String(c.dataset.id === onboard.instrument)));
  $$('#levelGrid .choice').forEach((c) => c.setAttribute('aria-checked', String(c.dataset.id === onboard.level)));
  paintOnboard(); view('onboard');
}
function paintOnboard() {
  const one = onboard.step === 1;
  $('#onboardStep').textContent = `STEP ${onboard.step} OF 2`;
  $('#onboardHeading').textContent = one ? `Welcome, ${firstName()}. What will you play?` : 'How would you describe your level?';
  $('#onboardLede').textContent = one ? 'Pick your instrument. You can change it any time in your profile.' : 'This shapes the exercises Stella recommends. Be honest; it only helps you.';
  $('#instrumentGrid').hidden = !one; $('#levelGrid').hidden = one; $('#onboardBack').hidden = one;
  $('#onboardNext').textContent = one ? 'Continue' : 'Start learning';
}
const firstName = () => (S.profile?.display_name || S.store?.user?.name || 'there').split(' ')[0];

/* ================================================================== SHELL WIRING */
function wireShell() {
  // generic navigation helpers for dynamically built content
  document.addEventListener('click', (e) => {
    const goto = e.target.closest('[data-goto]'); if (goto) { A().showPanel(goto.dataset.goto); return; }
    const open = e.target.closest('[data-open-song]'); if (open) { const s = resolveSong(open.dataset.openSong); if (s) ctx.songs.show(s); return; }
    const start = e.target.closest('[data-start-song]'); if (start) { const s = resolveSong(start.dataset.startSong); if (s) ctx.startSong(s); }
  });
  $('#logoutButton').addEventListener('click', () => exitToAuth(''));
  $('#profileLogout').addEventListener('click', () => exitToAuth(''));
  $('#profileSignupCta').addEventListener('click', async () => { await exitToAuth(''); ctx.showSignup?.(); });
  $('#openSongPage').addEventListener('click', () => { const s = A().getCurrentSong(); if (s) ctx.songs.show(s); });
  $('#profileForm').addEventListener('submit', saveProfile);

  document.addEventListener('stella:panel', (e) => {
    const name = e.detail.name;
    if (name !== 'studio') tracker.flush('panel');
    if (name === 'dashboard') renderDashboard();
    if (name === 'profile') fillProfile();
    if (name === 'stats') renderChordAccuracy();
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') tracker.flush('hidden'); });
  window.addEventListener('pagehide', () => tracker.flush('hide'));
  document.addEventListener('stella:song-loaded', (e) => tracker.begin(e.detail.song));
  document.addEventListener('stella:attempt', (e) => tracker.attempt(e.detail));
  document.addEventListener('stella:chord', () => tracker.touch());
  document.addEventListener('stella:favorite-toggled', onAppFavoriteToggled);
  document.addEventListener('stella:library-changed', debounce(syncCustomSongs, 700));

  ctx.songs = initSongs(ctx);
  ctx.uploads = initUploads(ctx);
  ctx.assistant = initAssistant(ctx);
}

/** Favourites toggled from app.js's own cards: persist, and roll back the UI if persisting fails. */
async function onAppFavoriteToggled(e) {
  const { song, favorite } = e.detail;
  if (!S.store || !song) return;
  try {
    if (favorite) await S.store.favorites.add(song); else await S.store.favorites.remove(song.id);
    if (favorite) S.favorites.set(song.id, snapshot(song)); else S.favorites.delete(song.id);
    renderDashboard();
    document.dispatchEvent(new CustomEvent('stella:favorites-synced'));
  } catch (error) {
    toast(error.message, 'error');
    A().hydrate({ favorites: [...S.favorites.keys()] });
  }
}

/** Chord sheets built in "Write a chord sheet" live in app.js; mirror them into the account. */
let syncing = Promise.resolve();
function syncCustomSongs() {
  syncing = syncing.then(async () => {
    if (!S.store) return;
    const local = A().getLibrary().customSongs;
    const known = new Map(S.userSongs.filter((s) => s.kind === 'sheet').map((s) => [s.id, s]));
    try {
      for (const song of local) {
        if (!known.has(song.id)) {
          const saved = await S.store.songs.save({ ...song, kind: 'sheet', clientId: song.id, chords: song.chords.map((c) => (typeof c === 'string' ? c : c.name)) });
          S.userSongs = [saved, ...S.userSongs.filter((s) => s.id !== saved.id)];
        }
      }
      for (const [id, song] of known) if (!local.some((s) => s.id === id)) { await S.store.songs.remove(song); S.userSongs = S.userSongs.filter((s) => s.id !== id); }
      document.dispatchEvent(new CustomEvent('stella:user-songs-changed'));
    } catch (error) { toast(`Could not save your chord sheet to your account. ${error.message}`, 'error'); }
  });
}

/* ================================================================== IDENTITY / INSTRUMENT / PROFILE */
function paintIdentity() {
  const name = S.profile.display_name || S.store.user.name;
  const guest = S.store.mode === 'guest';
  ['#sidebarAvatar', '#topAvatar'].forEach((s) => { $(s).textContent = initials(name); });
  $('#sidebarName').textContent = name;
  $('#sidebarSub').textContent = guest ? 'Guest · this browser only' : S.store.user.email;
  $('#logoutButton').textContent = guest ? 'Leave guest mode' : 'Log out';
}

function applyInstrument() {
  const def = instrument();
  document.body.dataset.instrument = def.id;
  $('#instrumentChip').textContent = def.name;
  const pn = $('#practiceNote'); const tn = $('#tunerNote');
  if (def.livePractice) { pn.hidden = true; tn.hidden = true; }
  else {
    pn.hidden = false; pn.textContent = `You are set to ${def.name}. Live microphone checking is built for guitar, so practice runs in Flow mode with the metronome. Chord sheets and diagrams still follow your instrument.`;
    tn.hidden = false; tn.textContent = 'The tuner listens for guitar strings in standard tuning. It may not read other instruments correctly.';
  }
  A().setBeginnerAvailable(def.livePractice, 'Wait-for-me mode needs live microphone checking, which is guitar-only for now.');
  document.dispatchEvent(new CustomEvent('stella:instrument-changed', { detail: { instrument: def } }));
}

function fillProfile() {
  if (!S.profile) return;
  const guest = S.store.mode === 'guest';
  const name = S.profile.display_name || S.store.user.name;
  $('#profileAvatar').textContent = initials(name); $('#profileName').textContent = name;
  $('#profileEmail').textContent = guest ? 'Guest · no account' : S.store.user.email;
  $('#profileDisplayName').value = S.profile.display_name || '';
  setChildren($('#profileInstrument'), selectableInstruments().map((i) => h('option', { value: i.id, selected: i.id === S.profile.instrument }, `${i.name}${i.status === 'preview' ? ' (sheets & practice)' : ''}`)));
  setChildren($('#profileLevel'), LEVELS.map((l) => h('option', { value: l.id, selected: l.id === S.profile.level }, l.name)));
  const joined = S.profile.created_at ? new Date(S.profile.created_at).toLocaleDateString(undefined, { year: 'numeric', month: 'long' }) : '—';
  const stats = A().getPracticeStats();
  setChildren($('#profileFacts'),
    h('dt', {}, 'Account'), h('dd', {}, guest ? 'Guest (saved in this browser only)' : 'Signed in · synced to your account'),
    h('dt', {}, 'Member since'), h('dd', {}, guest ? '—' : joined),
    h('dt', {}, 'Lessons completed'), h('dd', {}, String(S.lessons.size)),
    h('dt', {}, 'Total practice'), h('dd', {}, formatMinutes(stats.practiceSeconds)));
  $('#profileSignupCta').hidden = !guest;
  $('#profileLogout').textContent = guest ? 'Leave guest mode' : 'Log out';
}

async function saveProfile(e) {
  e.preventDefault();
  const msg = $('#profileMessage');
  const name = $('#profileDisplayName').value.trim();
  if (!name) return say(msg, 'Display name cannot be empty.', 'error');
  await guarded($('#profileSave'), async () => {
    try {
      S.profile = await S.store.profile.update({ display_name: name, instrument: $('#profileInstrument').value, level: $('#profileLevel').value });
      say(msg, 'Saved.', 'ok'); paintIdentity(); applyInstrument(); fillProfile(); renderDashboard();
    } catch (error) { say(msg, error.message, 'error'); }
  });
}

/* ================================================================== PRACTICE TRACKING */
const tracker = {
  song: null, base: null, chords: {}, lastSave: 0,
  reset() { this.song = null; this.base = A().getPracticeStats(); this.chords = {}; },
  begin(song) { this.flush('song'); this.song = song; this.base = A().getPracticeStats(); this.chords = {}; this.persistPosition(); },
  attempt({ chord, correct }) {
    if (!chord) return;
    const c = (this.chords[chord] ||= { ok: 0, miss: 0 });
    if (correct) c.ok += 1; else c.miss += 1;
  },
  touch() { if (Date.now() - this.lastSave > 20000) this.persistPosition(); },
  async persistPosition() {
    if (!S.store || !this.song) return;
    this.lastSave = Date.now();
    const vs = A().state;
    const last = { songId: this.song.id, songTitle: this.song.title, chordIndex: Math.max(0, vs.currentChordIndex || 0), bpm: vs.bpm, mode: vs.mode, updatedAt: new Date().toISOString() };
    try { S.profile = { ...S.profile, ...(await S.store.profile.update({ last_session: last })) }; } catch (error) { console.warn('STELLA: could not save position', error); }
  },
  async flush(reason) {
    const song = this.song; if (!song || !S.store) return;
    const now = A().getPracticeStats(); const b = this.base; const chordDelta = this.chords;
    this.base = now; this.chords = {};
    const seconds = Math.max(0, Math.round(now.practiceSeconds - b.practiceSeconds));
    const attempts = Math.max(0, now.attempts - b.attempts); const correct = Math.max(0, now.correctChords - b.correctChords);
    const mistakes = Math.max(0, now.mistakes - b.mistakes);
    if (seconds < 5 && attempts === 0) return;
    const accuracy = attempts ? Math.round((correct / attempts) * 100) : 0;
    const row = { song_id: song.id, song_title: song.title, instrument: S.profile.instrument, seconds, attempts, correct, mistakes, accuracy };
    try {
      for (const pending of S.unsynced.splice(0)) await S.store.sessions.add(pending);
      await S.store.sessions.add(row);
      S.sessions = [{ ...row, created_at: new Date().toISOString() }, ...S.sessions].slice(0, 60);
    } catch (error) { S.unsynced.push(row); toast(`Could not save this practice session. It will retry. ${error.message}`, 'error'); }
    try {
      const prev = S.progress.get(song.id) || { verified_chords: 0, best_accuracy: 0 };
      const verified = prev.verified_chords + correct;
      const total = Math.max(1, (song.chords?.length || 1) * PASSES_TO_COMPLETE);
      const percent = Math.min(100, Math.round((verified / total) * 100));
      const prog = { song_id: song.id, song_title: song.title, percent, verified_chords: verified, best_accuracy: Math.max(prev.best_accuracy, attempts >= 3 ? accuracy : 0), last_practiced: new Date().toISOString() };
      await S.store.progress.upsert(prog); S.progress.set(song.id, prog);
      if (percent >= 100 && !S.lessons.has(song.id)) {
        await S.store.lessons.add({ song_id: song.id, song_title: song.title }); S.lessons.add(song.id);
        toast(`Lesson complete: ${song.title}`, 'success');
      }
      const merged = { ...(S.profile.chord_stats || {}) };
      for (const [c, v] of Object.entries(chordDelta)) merged[c] = { ok: (merged[c]?.ok || 0) + v.ok, miss: (merged[c]?.miss || 0) + v.miss };
      const vs = A().state;
      S.profile = { ...S.profile, ...(await S.store.profile.update({ stats: now, chord_stats: merged,
        last_session: { songId: song.id, songTitle: song.title, chordIndex: Math.max(0, vs.currentChordIndex || 0), bpm: vs.bpm, mode: vs.mode, updatedAt: new Date().toISOString() } })) };
      this.lastSave = Date.now();
    } catch (error) { toast(`Could not save your progress. ${error.message}`, 'error'); }
    if (document.body.dataset.view === 'app' && $('#dashboardSection').classList.contains('active')) renderDashboard();
  }
};

/** Reload the last song silently so Practice opens where the person left off. */
function resumeLastSession() {
  const last = S.profile?.last_session;
  const song = last && resolveSong(last.songId);
  if (!song || !Array.isArray(song.chords) || !song.chords.length) return;
  if (A().loadSong(song, { openStudio: false, remember: false, toast: false, emit: false, resumed: true })) {
    if (Number.isInteger(last.chordIndex)) A().seekToChord(Math.min(last.chordIndex, song.chords.length - 1));
    tracker.song = song; tracker.base = A().getPracticeStats(); tracker.chords = {};
  }
}

/* ================================================================== DASHBOARD */
function weakChordList() {
  const stats = S.profile?.chord_stats || {};
  return Object.entries(stats).map(([chord, v]) => ({ chord, total: v.ok + v.miss, acc: v.ok / Math.max(1, v.ok + v.miss) }))
    .filter((x) => x.total >= 3 && x.acc < 0.8).sort((a, b) => a.acc - b.acc);
}

function recommend() {
  const weak = weakChordList(); const li = levelIndex(S.profile?.level);
  return EXERCISES.filter((e) => !S.lessons.has(e.id)).map((e, order) => {
    const hit = weak.find((w) => e.focus.includes(w.chord));
    let score = -Math.abs(levelIndex(e.level) - li) * 15 - order;
    let reason = e.level === S.profile.level ? `A good fit for your ${e.level} level` : `Next step up from ${e.level === 'beginner' ? 'the basics' : 'your current drills'}`;
    if (hit) { score += 100 - hit.acc * 50; reason = `${hit.chord} needs work (${Math.round(hit.acc * 100)}% accurate)`; }
    return { e, score, reason };
  }).sort((a, b) => b.score - a.score).slice(0, 3);
}

function streakDays(daily) {
  let n = 0; const d = new Date();
  const key = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  if (!(daily[key(d)] > 0)) d.setDate(d.getDate() - 1); // today not practised yet doesn't break the streak
  while (daily[key(d)] > 0) { n += 1; d.setDate(d.getDate() - 1); }
  return n;
}

const empty = (text, action) => h('div', { class: 'empty-state' }, text, action ? h('div', {}, action) : null);
const cardHead = (title, linkText, goto) => h('div', { class: 'card-head' }, h('h2', {}, title), linkText ? h('button', { class: 'text-btn', type: 'button', data: { goto } }, linkText) : null);

function renderDashboard() {
  if (!S.profile) return;
  const now = new Date(); const hour = now.getHours();
  $('#dashDate').textContent = now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).toUpperCase();
  const hello = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  setChildren($('#dashGreeting'), `${hello}, `, h('em', {}, firstName() + '.'));
  const guest = S.store.mode === 'guest';
  const gn = $('#guestNotice'); gn.hidden = !guest;
  if (guest) setChildren(gn, h('b', {}, 'Guest mode. '), 'Progress is saved in this browser only. ',
    h('button', { class: 'link-btn', type: 'button', onClick: async () => { await exitToAuth(''); ctx.showSignup?.(); } }, 'Create an account'), ' to keep it across devices.');

  /* continue learning */
  const last = S.profile.last_session; const lastSong = last && resolveSong(last.songId);
  if (lastSong) {
    const prog = S.progress.get(lastSong.id)?.percent || 0;
    const n = lastSong.chords?.length || 0;
    setChildren($('#dashContinue'), h('span', { class: 'mini-label' }, 'CONTINUE LEARNING'), h('h2', {}, lastSong.title), h('small', {}, `${lastSong.artist || ''} · chord ${Math.min((last.chordIndex || 0) + 1, Math.max(n, 1))} of ${n} · ${last.bpm || lastSong.bpm} BPM · ${timeAgo(last.updatedAt)}`),
      h('div', { class: 'bar', style: 'margin-top:1rem' }, h('i', { style: `width:${prog}%` })), h('small', {}, `${prog}% learned`),
      h('div', {}, h('button', { class: 'btn', type: 'button', onClick: () => resumeNow(lastSong, last) }, 'Resume practice')));
  } else {
    const first = EXERCISES.find((e) => e.id === 'drill-open-warmup') || EXERCISES[0];
    setChildren($('#dashContinue'), h('span', { class: 'mini-label' }, 'START HERE'), h('h2', {}, 'Your first lesson'), h('small', {}, `${first.title} · ${first.chords.length} chords · ${first.bpm} BPM. Short, gentle, and a good way to meet the practice lane.`),
      h('div', {}, h('button', { class: 'btn', type: 'button', data: { startSong: first.id } }, 'Begin warm-up')));
  }

  /* this week */
  const daily = A().getPracticeStats().dailyPractice || {}; let week = 0; const d = new Date();
  for (let i = 0; i < 7; i += 1) { const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; week += Number(daily[k]) || 0; d.setDate(d.getDate() - 1); }
  const lifetime = A().getPracticeStats();
  setChildren($('#dashStats'), h('div', { class: 'card-head' }, h('h2', {}, 'This week')),
    h('div', { class: 'stat-pairs' },
      h('div', { class: 'stat' }, h('b', {}, formatMinutes(week)), h('small', {}, 'practised')),
      h('div', { class: 'stat' }, h('b', {}, `${lifetime.accuracy}%`), h('small', {}, 'accuracy')),
      h('div', { class: 'stat' }, h('b', {}, String(streakDays(daily))), h('small', {}, 'day streak')),
      h('div', { class: 'stat' }, h('b', {}, String(S.lessons.size)), h('small', {}, 'lessons done'))));

  /* learning progress */
  const prog = [...S.progress.values()].slice(0, 5);
  setChildren($('#dashProgress'), cardHead('Learning progress', 'All progress', 'stats'),
    prog.length ? h('ul', { class: 'list' }, prog.map((p) => h('li', { class: 'list-row' },
      h('div', {}, h('b', {}, p.song_title), h('div', { class: 'bar' }, h('i', { style: `width:${p.percent}%` }))),
      h('span', { class: `badge ${p.percent >= 100 ? 'ok' : ''}` }, p.percent >= 100 ? 'Learned' : `${p.percent}%`))))
      : empty('Practise any song and your progress will appear here.', h('button', { class: 'btn ghost small', type: 'button', data: { goto: 'discover' } }, 'Find a song')),
    h('p', { class: 'quiet-note', style: 'margin-top:.8rem' }, `A song counts as learned after ${PASSES_TO_COMPLETE} passes' worth of verified chords.`));

  /* instrument */
  const def = instrument(); const lvl = LEVELS.find((l) => l.id === S.profile.level);
  setChildren($('#dashInstrument'), cardHead('Your instrument'), h('div', { class: 'profile-head' }, h('span', { class: 'avatar big' }, def.glyph), h('div', {}, h('b', {}, def.name), h('small', {}, `${lvl?.name || ''} level`))),
    h('p', { class: 'quiet-note', style: 'margin:.8rem 0' }, def.tagline), h('button', { class: 'btn ghost small', type: 'button', data: { goto: 'profile' } }, 'Change'));

  /* recommended */
  const recs = recommend();
  setChildren($('#dashRecommended'), cardHead('Recommended for you', 'Browse all', 'discover'),
    recs.length ? h('div', { class: 'rec-grid' }, recs.map(({ e, reason }) => h('div', { class: 'rec' },
      h('b', {}, e.title), h('div', { class: 'chord-row' }, [...new Set(e.chords)].map((c) => h('span', { class: 'chord-pill' }, c))),
      h('p', {}, reason), h('div', {}, h('button', { class: 'btn ghost small', type: 'button', data: { startSong: e.id } }, 'Start drill')))))
      : empty('You have completed every drill. Try a full song from Find songs.', h('button', { class: 'btn ghost small', type: 'button', data: { goto: 'discover' } }, 'Find songs')));

  /* history / recent / favourites */
  setChildren($('#dashHistory'), cardHead('Practice history'),
    S.sessions.length ? h('ul', { class: 'list' }, S.sessions.slice(0, 5).map((s) => h('li', { class: 'list-row' },
      h('div', {}, h('b', {}, s.song_title), h('small', {}, `${formatMinutes(s.seconds)}${s.attempts ? ` · ${s.accuracy}% accurate` : ''}`)), h('small', {}, timeAgo(s.created_at)))))
      : empty('No sessions yet. Your first one will be recorded automatically.'));

  const recentIds = [...new Set(S.sessions.map((s) => s.song_id))].slice(0, 5);
  setChildren($('#dashRecent'), cardHead('Recently practised', 'Library', 'library'),
    recentIds.length ? h('ul', { class: 'list' }, recentIds.map((id) => { const s = resolveSong(id); const t = s?.title || S.sessions.find((x) => x.song_id === id)?.song_title;
      return h('li', { class: 'list-row' }, h('div', {}, h('b', {}, t), h('small', {}, s?.artist || '')), s ? h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Practise ${t}`, data: { startSong: id } }, '▶') : null); }))
      : empty('Songs you practise will show up here.'));

  const favs = [...S.favorites.values()].slice(0, 5);
  setChildren($('#dashFavorites'), cardHead('Favourite songs', favs.length ? 'Library' : '', 'library'),
    favs.length ? h('ul', { class: 'list' }, favs.map((s) => h('li', { class: 'list-row' }, h('div', {}, h('b', {}, s.title), h('small', {}, s.artist || '')),
      h('button', { class: 'text-btn', type: 'button', data: { openSong: s.id } }, 'Open'))))
      : empty('Tap ♡ on any song to keep it here.'));
}

function resumeNow(song, last) {
  if (!ctx.startSong(song, { resumed: true, toast: false })) return;
  if (Number.isInteger(last.chordIndex)) A().seekToChord(Math.min(last.chordIndex, song.chords.length - 1));
  toast(`Resumed ${song.title}`, 'success');
}

function renderChordAccuracy() {
  const box = $('#chordAccuracy'); if (!box || !S.profile) return;
  const live = { ...(S.profile.chord_stats || {}) };
  for (const [c, v] of Object.entries(tracker.chords)) live[c] = { ok: (live[c]?.ok || 0) + v.ok, miss: (live[c]?.miss || 0) + v.miss };
  const rows = Object.entries(live).map(([c, v]) => ({ c, total: v.ok + v.miss, acc: v.ok / Math.max(1, v.ok + v.miss) })).filter((r) => r.total).sort((a, b) => a.acc - b.acc);
  setChildren(box, h('div', { class: 'card-head' }, h('h2', {}, 'Accuracy by chord')),
    rows.length ? h('div', { class: 'acc-table' }, rows.map((r) => h('div', { class: 'acc-row' }, h('b', {}, r.c), h('div', { class: 'bar' }, h('i', { style: `width:${Math.round(r.acc * 100)}%` })), h('small', {}, `${Math.round(r.acc * 100)}% · ${r.total} tries`))))
      : empty('Connect your microphone and practise in “Wait for me” mode to see which chords need attention.'));
}

boot().catch((error) => {
  console.error('STELLA boot failed', error);
  $('#bootScreen').append(h('p', { class: 'auth-message error' }, `STELLA could not start: ${error.message}`));
});
