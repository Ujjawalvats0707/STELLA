/*
 * Personal song uploads. Audio previews locally the moment a file is chosen.
 * Saving writes to the signed-in account (private Supabase Storage bucket +
 * a row protected by row-level security). In guest mode, notes and chord
 * sheets are kept in this browser and audio lasts only for the open tab; the
 * interface says so instead of pretending otherwise.
 */
import { assertAudio, MAX_AUDIO_BYTES } from './store.js';
import { chordsInSheet } from './catalog.js';
import { $, h, setChildren } from './dom.js';

const A = () => window.STELLA;
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

export function initUploads(ctx) {
  const form = $('#uploadForm'); const drop = $('#audioDrop'); const fileInput = $('#audioFileInput');
  const preview = $('#audioPreview'); const player = $('#audioPreviewPlayer'); const meta = $('#audioMeta');
  const status = $('#uploadStatus'); const submit = $('#uploadSubmit');
  let file = null; let previewUrl = null; let editing = null;

  const say = (text, kind = '') => { status.textContent = text; status.className = `auth-message${kind ? ` ${kind}` : ''}`; };

  function paintHint() {
    $('#uploadHint').textContent = ctx.isGuest
      ? 'Guest mode: notes and chord sheets are saved in this browser. Audio plays only until you close the tab. Create an account to store audio.'
      : `Audio is stored privately in your account (up to ${MAX_AUDIO_BYTES / 1048576} MB per file). Only you can open it.`;
  }

  /* ---------- audio selection + local preview ---------- */
  function clearFile() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null; file = null; fileInput.value = '';
    player.removeAttribute('src'); player.load(); preview.hidden = true;
  }
  function choose(f) {
    if (!f) return;
    try { assertAudio(f); } catch (error) { say(error.message, 'error'); return; }
    clearFile(); file = f; previewUrl = URL.createObjectURL(f);
    player.src = previewUrl; preview.hidden = false;
    meta.textContent = `${f.name} · ${mb(f.size)}`;
    if (!$('#uploadTitle').value.trim()) $('#uploadTitle').value = f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
    say('Preview ready. Press play above to listen before saving.');
  }
  $('#audioBrowse').addEventListener('click', (e) => { e.stopPropagation(); fileInput.click(); });
  drop.addEventListener('click', () => fileInput.click());
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
  fileInput.addEventListener('change', () => choose(fileInput.files?.[0]));
  ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('drag-over'); }));
  ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, () => drop.classList.remove('drag-over')));
  drop.addEventListener('drop', (e) => { e.preventDefault(); choose(e.dataTransfer?.files?.[0]); });
  $('#audioClear').addEventListener('click', () => { clearFile(); say(''); });

  /* ---------- practice chords from a sheet: only shapes the engine can verify ---------- */
  function practiceChords(text) {
    const supported = A().getSupportedChords();
    return chordsInSheet(text).map((t) => t.split('/')[0]).map((t) => supported.find((n) => n.toLowerCase() === t.toLowerCase())).filter(Boolean).slice(0, 128);
  }

  /* ---------- save ---------- */
  function reset() {
    form.reset(); clearFile(); editing = null; $('#uploadBpm').value = '92';
    submit.textContent = 'Save to my library'; $('#cancelEdit')?.remove();
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = $('#uploadTitle').value.trim(); const sheetText = $('#uploadSheet').value; const notes = $('#uploadNotes').value.trim();
    if (!title) return say('Give the song a title.', 'error');
    if (!file && !editing && !sheetText.trim() && !notes) return say('Add an audio file, a chord sheet or some notes first.', 'error');
    const chords = practiceChords(sheetText);
    const base = { title, artist: $('#uploadArtist').value.trim(), bpm: Number($('#uploadBpm').value) || 92, sheetText, notes, chords };
    const song = editing
      ? { ...editing, ...base }
      : { ...base, kind: file ? 'upload' : 'sheet', clientId: file ? null : `sheet-${crypto.randomUUID()}` };
    if (!editing && !file) song.id = song.clientId;
    submit.disabled = true; say(file ? 'Uploading…' : 'Saving…');
    try {
      await ctx.store.songs.save(song, file);
      await ctx.refreshUserSongs();
      const skipped = chordsInSheet(sheetText).length - chords.length;
      say(`Saved “${title}”.${chords.length ? ` ${chords.length} chords are ready to practise.` : ''}${skipped > 0 ? ` ${skipped} chord${skipped > 1 ? 's' : ''} STELLA cannot verify yet were left out of practice.` : ''}`, 'ok');
      reset();
    } catch (error) { say(error.message, 'error'); }
    finally { submit.disabled = false; }
  });

  /* ---------- list ---------- */
  const list = $('#uploadList');
  function paintList() {
    const songs = ctx.userSongs;
    if (!songs.length) return setChildren(list, h('div', { class: 'empty-state' }, 'Nothing here yet. Add an audio file, or paste a chord sheet you own.'));
    setChildren(list, songs.map((s) => {
      const audioSlot = h('div');
      return h('article', { class: 'upload-item' },
        h('header', {}, h('div', {}, h('b', {}, s.title), h('div', {}, h('small', {}, [s.artist, `${s.bpm} BPM`].filter(Boolean).join(' · ')))),
          h('div', { class: 'chord-row' }, h('span', { class: `badge ${s.audio ? 'user' : ''}` }, s.audio ? 'Audio' : 'Sheet'), s.chords.length ? h('span', { class: 'badge' }, `${s.chords.length} chords`) : null)),
        s.notes ? h('small', {}, s.notes.length > 140 ? `${s.notes.slice(0, 140)}…` : s.notes) : null,
        s.sheetText ? h('pre', {}, s.sheetText.split(/\r?\n/).slice(0, 6).join('\n')) : null,
        audioSlot,
        h('div', { class: 'upload-actions' },
          s.audio ? h('button', { class: 'btn ghost small', type: 'button', onClick: (ev) => loadAudio(s, audioSlot, ev.currentTarget) }, 'Play audio') : null,
          s.chords.length ? h('button', { class: 'btn small', type: 'button', onClick: () => ctx.startSong(s) }, 'Practise') : null,
          h('button', { class: 'btn ghost small', type: 'button', onClick: () => ctx.songs.show(s) }, 'Open'),
          h('button', { class: 'btn ghost small', type: 'button', onClick: () => edit(s) }, 'Edit'),
          h('button', { class: 'btn ghost small', type: 'button', onClick: () => remove(s) }, 'Delete')));
    }));
  }

  async function loadAudio(song, slot, button) {
    button.disabled = true;
    try {
      const url = await ctx.store.songs.audioUrl(song);
      if (!url) throw new Error(song.audio?.sessionOnly ? 'Guest audio is only kept while the tab stays open. Create an account to store audio.' : 'The audio file is not available.');
      setChildren(slot, h('audio', { controls: true, autoplay: true, src: url }));
      button.remove();
    } catch (error) { setChildren(slot, h('p', { class: 'auth-message error' }, error.message)); button.disabled = false; }
  }

  function edit(song) {
    editing = song; clearFile();
    $('#uploadTitle').value = song.title; $('#uploadArtist').value = song.artist || ''; $('#uploadBpm').value = String(song.bpm || 92);
    $('#uploadSheet').value = song.sheetText || ''; $('#uploadNotes').value = song.notes || '';
    submit.textContent = 'Save changes';
    if (!$('#cancelEdit')) submit.after(h('button', { id: 'cancelEdit', class: 'btn ghost', type: 'button', onClick: () => { reset(); say(''); } }, 'Cancel'));
    say(song.audio ? 'Editing. Choose a new audio file only if you want to replace the current one.' : 'Editing.');
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function remove(song) {
    if (!window.confirm(`Delete “${song.title}”? This also removes its audio.`)) return;
    try { await ctx.store.songs.remove(song); await ctx.refreshUserSongs(); ctx.toast(`Deleted “${song.title}”`); if (editing?.id === song.id) reset(); }
    catch (error) { ctx.toast(error.message, 'error'); }
  }

  document.addEventListener('stella:user-songs-changed', paintList);
  document.addEventListener('stella:signed-in', () => { paintHint(); paintList(); reset(); say(''); });
  document.addEventListener('stella:signed-out', () => { reset(); setChildren(list); });
  paintHint();

  return { prefill({ title = '', artist = '' } = {}) { reset(); $('#uploadTitle').value = title; $('#uploadArtist').value = artist; say('Paste a chord sheet you own or have permission to use, then save.'); } };
}
