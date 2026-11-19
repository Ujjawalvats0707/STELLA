/*
 * Songs: search, the song page (chord sheet, diagrams, sections), and the
 * practice page's live chord sheet. Chord sheets only ever come from the
 * built-in public-domain catalog or from the user. For anything else we
 * link out to legitimate sources and never invent a chart.
 */
import { searchCatalog, externalSourceLinks, sectionSong, chordsInSheet } from './catalog.js';
import { chordCard, voicingNotes, chordTones } from './diagrams.js';
import { $, $$, h, setChildren, chordLine, debounce } from './dom.js';

const A = () => window.STELLA;

export function initSongs(ctx) {
  let abort = null;
  let results = { local: [], remote: [], query: '', remoteState: 'idle', remoteError: '' };
  let current = null;
  let backTo = 'discover';

  /* ======================================================== search */
  const status = $('#searchStatus');
  const box = $('#searchResults');
  const input = $('#discoverSearch');

  function artFor(song, i = 0) {
    const tone = ['art-clay', 'art-sage', 'art-sand', 'art-ink'][i % 4];
    return h('div', { class: `art ${tone}`, 'aria-hidden': 'true' }, (song.title || '♪').slice(0, 1).toUpperCase());
  }

  function badges(song) {
    const t = song.source?.type;
    const out = [];
    if (t === 'public-domain') out.push(h('span', { class: 'badge pd' }, 'Public domain · chord sheet'));
    else if (t === 'original') out.push(h('span', { class: 'badge ok' }, 'STELLA drill'));
    else if (t === 'user') out.push(h('span', { class: 'badge user' }, song.source.label));
    else out.push(h('span', { class: 'badge meta' }, 'No chord sheet here'));
    if (song.chords?.length) out.push(h('span', { class: 'badge' }, `${song.chords.length} chords`));
    return out;
  }

  function resultRow(song, i) {
    const fav = ctx.isFavorite(song.id);
    const sub = [song.artist, song.album, song.year].filter(Boolean).join(' · ');
    return h('article', { class: 'result' },
      artFor(song, i),
      h('div', {}, h('h3', {}, song.title), h('p', {}, sub), h('div', { class: 'meta' }, badges(song))),
      h('div', { class: 'actions' },
        song.chords?.length ? h('button', { class: 'btn small', type: 'button', onClick: () => ctx.startSong(song) }, 'Learn') : null,
        h('button', { class: 'btn ghost small', type: 'button', onClick: () => show(song) }, song.chords?.length ? 'Chord sheet' : 'Find chords'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-pressed': String(fav), 'aria-label': fav ? `Remove ${song.title} from favourites` : `Add ${song.title} to favourites`, onClick: () => ctx.toggleFavorite(song) }, fav ? '♥' : '♡')));
  }

  function paintResults() {
    const q = results.query;
    if (!q) { setChildren(box); status.textContent = 'Search the STELLA catalog and your own songs. Online lookup finds titles and artists, and links to places that have chords.'; return; }
    const rows = [];
    if (results.local.length) rows.push(...results.local.map(resultRow));
    if (results.remote.length) {
      rows.push(h('p', { class: 'mini-label', style: 'margin:1rem 0 .2rem' }, 'MORE SONGS · TITLES AND ARTISTS ONLY'));
      rows.push(...results.remote.map((s, i) => resultRow(s, i + 2)));
    }
    setChildren(box, rows.length ? rows : h('div', { class: 'empty-state' }, `No songs found for “${q}”.`, results.remoteState === 'error' ? ' Online lookup is unavailable right now.' : ' Try a different spelling, or write your own chord sheet.'));
    const parts = [`${results.local.length} in STELLA`];
    if (results.remoteState === 'loading') parts.push('searching online…');
    else if (results.remoteState === 'done') parts.push(`${results.remote.length} online`);
    else if (results.remoteState === 'error') parts.push(results.remoteError);
    else if (results.remoteState === 'off') parts.push(ctx.cfg?.reachable ? 'online lookup is switched off on this server' : 'online lookup needs the STELLA server');
    status.textContent = parts.join(' · ');
  }

  async function run(raw) {
    const q = String(raw || '').trim();
    abort?.abort();
    results = { local: [], remote: [], query: q, remoteState: 'idle', remoteError: '' };
    if (!q) return paintResults();
    results.local = searchCatalog(q, ctx.userSongs);
    const canRemote = ctx.cfg?.reachable && ctx.cfg?.songSearch && q.length >= 2;
    results.remoteState = canRemote ? 'loading' : 'off';
    paintResults();
    if (!canRemote) return;
    abort = new AbortController();
    try {
      const res = await fetch(`/api/songs/search?q=${encodeURIComponent(q)}`, { signal: abort.signal, headers: { Accept: 'application/json' } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Lookup failed (${res.status})`);
      const have = new Set(results.local.map((s) => `${s.title}|${s.artist}`.toLowerCase()));
      results.remote = (data.results || []).filter((r) => !have.has(`${r.title}|${r.artist}`.toLowerCase())).map(stubSong);
      results.remoteState = 'done';
    } catch (error) {
      if (error.name === 'AbortError') return;
      results.remoteState = 'error'; results.remoteError = error.message;
    }
    paintResults();
  }
  const runDebounced = debounce(run, 350);

  function stubSong(r) {
    return { id: r.id, title: r.title, artist: r.artist, album: r.album, year: r.year, kind: 'external', category: 'External', style: 'Strumming', bpm: 92, tuning: 'Standard',
      chords: [], sections: null, source: { type: 'metadata', label: 'Metadata only', provider: r.source }, links: externalSourceLinks(r.title, r.artist) };
  }

  $('#songSearchForm').addEventListener('submit', (e) => { e.preventDefault(); runDebounced.cancel(); run(input.value); });
  input.addEventListener('input', () => runDebounced(input.value));
  $('#q').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault(); input.value = e.target.value; ctx.goto('discover'); run(input.value);
  });
  document.addEventListener('stella:favorites-synced', () => { if (results.query) paintResults(); if (current && $('#songSection').classList.contains('active')) renderSong(); });
  document.addEventListener('stella:user-songs-changed', () => { if (results.query) run(results.query); });
  document.addEventListener('stella:signed-in', () => { input.value = ''; run(''); });
  document.addEventListener('stella:signed-out', () => { input.value = ''; current = null; setChildren($('#songView')); });
  paintResults();

  /* ======================================================== song page */
  const sectionsOf = (song) => {
    if (song.sections?.length) return song.sections;
    if (song.sheetText || song.chords?.length) {
      return [{ name: song.kind === 'sheet' || song.kind === 'upload' ? 'Your chord sheet' : 'Progression', chords: song.chords || [], lines: song.sheetText ? song.sheetText.split(/\r?\n/) : [] }];
    }
    return [];
  };

  function show(song) {
    current = song.baseId ? ctx.resolveSong(song.baseId) || song : song;
    const active = $('.section.active')?.dataset.panel;
    if (active && active !== 'song') backTo = active;
    renderSong();
    ctx.goto('song');
    $('#songSection').scrollIntoView?.({ block: 'start' });
  }

  function renderSong() {
    const song = current; if (!song) return;
    const sections = sectionsOf(song);
    const practicable = Array.isArray(song.chords) && song.chords.length > 0;
    const fav = ctx.isFavorite(song.id);
    const supported = new Set(A().getSupportedChords());
    const unique = [...new Set(sections.flatMap((s) => s.chords || song.chords || []))];

    const hero = h('div', { class: 'song-hero' },
      artFor(song),
      h('div', { class: 'grow' }, h('span', { class: 'kicker' }, (song.category || 'Song').toUpperCase()), h('h1', {}, song.title),
        h('p', { class: 'lede' }, [song.artist, song.album, song.year].filter(Boolean).join(' · ')),
        h('div', { class: 'meta' }, badges(song), practicable ? h('span', { class: 'badge' }, `${song.bpm || 92} BPM`) : null, song.tuning && practicable ? h('span', { class: 'badge' }, `${song.tuning} tuning`) : null)),
      h('div', { class: 'head-actions' },
        practicable ? h('button', { class: 'btn', type: 'button', onClick: () => ctx.startSong(song) }, 'Start learning') : null,
        h('button', { class: 'btn ghost', type: 'button', 'aria-pressed': String(fav), onClick: () => ctx.toggleFavorite(song) }, fav ? '♥ In favourites' : '♡ Add to favourites')));

    const back = h('button', { class: 'link-btn', type: 'button', onClick: () => ctx.goto(backTo) }, '← Back');
    const body = [];

    if (song.description) body.push(h('p', { class: 'lede', style: 'margin-bottom:1rem' }, song.description));

    if (practicable || sections.some((s) => s.lines?.length)) {
      const nav = h('nav', { class: 'section-nav', 'aria-label': 'Song sections' }, sections.map((s, i) => h('button', { type: 'button', class: i === 0 ? 'active' : '', onClick: (e) => {
        $$('.section-nav button', $('#songView')).forEach((b) => b.classList.toggle('active', b === e.currentTarget));
        $(`#sec-${i}`, $('#songView'))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } }, s.name)));
      const sheet = h('div', {}, sections.map((s, i) => h('section', { class: 'sheet-section', id: `sec-${i}` },
        h('div', { class: 'sheet-head' }, h('h2', {}, s.name),
          practicable && sections.length > 1 && s.chords?.length ? h('button', { class: 'btn ghost small', type: 'button', onClick: () => ctx.startSong(sectionSong(song, i)) }, 'Practise this section') : null),
        s.chords?.length ? h('div', { class: 'progression', 'aria-label': `${s.name} chord progression` }, s.chords.flatMap((c, k) => [k ? h('span', { class: 'arrow', 'aria-hidden': 'true' }, '→') : null, h('span', { class: 'chord-pill' }, c)])) : null,
        (s.lines || []).map(chordLine))));
      body.push(h('div', { class: sections.length > 1 ? 'song-layout' : 'song-layout single' }, sections.length > 1 ? nav : null, sheet));

      if (unique.length) {
        body.push(h('div', { class: 'card', style: 'margin-top:1.2rem' }, h('div', { class: 'card-head' }, h('h2', {}, 'Chord diagrams'), h('small', {}, `${ctx.instrument.name} · ${unique.length} chord${unique.length > 1 ? 's' : ''}`)),
          h('div', { class: 'diagram-grid' }, unique.map((c) => chordCard(c, ctx.instrument, A().getChordInfo)))));
      }
      const skipped = (song.sheetText && song.kind !== 'catalog') ? chordsInSheet(song.sheetText).filter((c) => !supported.has(c)) : [];
      if (skipped.length) body.push(h('p', { class: 'quiet-note', style: 'margin-top:.8rem' }, `STELLA cannot verify ${[...new Set(skipped)].join(', ')} yet. They appear in your sheet but are left out of the practice lane.`));
      if (song.notes) body.push(h('div', { class: 'card', style: 'margin-top:1.2rem' }, h('h2', {}, 'Your notes'), h('p', { style: 'white-space:pre-wrap;margin-top:.5rem' }, song.notes)));
      if (song.audio) body.push(audioBlock(song));
    } else {
      body.push(externalBlock(song));
    }
    if (song.source?.note) body.push(h('p', { class: 'legal' }, song.source.note));
    setChildren($('#songView'), back, hero, ...body);
  }

  function externalBlock(song) {
    const links = song.links || externalSourceLinks(song.title, song.artist);
    return h('div', { class: 'source-box' },
      h('h2', {}, 'No chord sheet in STELLA yet'),
      h('p', { class: 'quiet-note', style: 'margin:.4rem 0' }, `STELLA only shows chord sheets that are public domain or that you provide, so we won’t invent one for “${song.title}”. These services publish their own transcriptions under their own terms:`),
      h('ul', {}, links.map((l) => h('li', {}, h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer' }, `${l.name} ↗`), h('small', {}, l.note)))),
      h('div', { class: 'stack', style: 'grid-auto-flow:column;justify-content:start;margin-top:1rem' },
        h('button', { class: 'btn', type: 'button', onClick: () => { ctx.uploads.prefill({ title: song.title, artist: song.artist }); ctx.goto('uploads'); } }, 'Add my own chord sheet'),
        h('button', { class: 'btn ghost', type: 'button', onClick: () => ctx.assistant.ask(`Which chords should I know before learning “${song.title}” by ${song.artist}? Give me general guidance, not a full chord chart.`) }, 'Ask Stella for guidance')),
      h('p', { class: 'legal' }, `Song details from ${song.source?.provider || 'MusicBrainz'}. Links open third-party sites in a new tab.`));
  }

  function audioBlock(song) {
    const holder = h('div', { class: 'card', style: 'margin-top:1.2rem' }, h('h2', {}, 'Your recording'), h('p', { class: 'quiet-note' }, 'Loading audio…'));
    ctx.store.songs.audioUrl(song).then((url) => {
      if (!url) return setChildren(holder, h('h2', {}, 'Your recording'), h('p', { class: 'quiet-note' }, song.audio.sessionOnly ? 'Guest uploads are not kept after you close this tab. Create an account to store audio.' : 'The audio file is not available.'));
      setChildren(holder, h('h2', {}, 'Your recording'), h('audio', { controls: true, src: url, preload: 'metadata', style: 'width:100%;margin-top:.6rem' }));
    }).catch((error) => setChildren(holder, h('h2', {}, 'Your recording'), h('p', { class: 'auth-message error' }, error.message)));
    return holder;
  }

  /* ======================================================== practice page: chord sheet + inspector */
  const sheetEl = $('#practiceSheet');

  function renderPracticeSheet() {
    const song = A().getCurrentSong(); if (!song) return;
    const sections = sectionsOf(song);
    let idx = 0;
    const unique = [...new Set(song.chords.map((c) => (typeof c === 'string' ? c : c.name)))];
    setChildren(sheetEl,
      h('div', { class: 'practice-sheet-head' }, h('h2', {}, 'Chord sheet'), h('small', {}, `${song.title} · tap a chord diagram to see its shape`)),
      sections.map((s) => h('div', { class: 'sheet-section', style: 'padding:.6rem 0 1rem' },
        h('span', { class: 'mini-label' }, s.name.toUpperCase()),
        h('div', { class: 'progression', style: 'margin-top:.5rem' }, (s.chords || []).map((c) => { const i = idx; idx += 1; return h('span', { class: 'chord-pill', data: { index: i } }, c); })))),
      h('div', { class: 'diagram-grid' }, unique.map((c) => chordCard(c, ctx.instrument, A().getChordInfo, { compact: true }))));
    paintNow(A().state.currentChordIndex);
  }

  /* The visualizer owns #currentChord, #nextChordLabel, .sequence and the fret shape. We only add the
     note names for the chosen instrument and highlight the matching chord in the sheet below. */
  function paintNow(index) {
    const song = A().getCurrentSong(); if (!song) return;
    const names = song.chords.map((c) => (typeof c === 'string' ? c : c.name));
    const i = Number.isInteger(index) && index >= 0 ? index : 0;
    const now = names[i];
    const info = now && A().getChordInfo(now);
    const def = ctx.instrument;
    $('#expectedNotes').textContent = !info ? '—' : def.diagram === 'fretboard' || !def.diagram ? voicingNotes(info.voicings[0]).join(' · ') : chordTones(info).join(' · ');
    $$('.chord-pill[data-index]', sheetEl).forEach((p) => p.classList.toggle('current-pill', Number(p.dataset.index) === i));
    $$('.chord-card', sheetEl).forEach((c) => c.classList.toggle('current', c.dataset.chord === now));
  }

  document.addEventListener('stella:song-loaded', renderPracticeSheet);
  document.addEventListener('stella:chord', (e) => paintNow(e.detail.index));
  document.addEventListener('stella:instrument-changed', () => { if (A().getCurrentSong()) renderPracticeSheet(); if (current) renderSong(); });
  document.addEventListener('stella:signed-in', renderPracticeSheet);
  if (A()?.getCurrentSong()) renderPracticeSheet();

  return { show, run };
}
