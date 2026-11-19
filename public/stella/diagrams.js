/*
 * Chord diagrams. Voicings come from the audio engine's CHORDS table (via
 * window.STELLA.getChordInfo), so what you see is exactly what the
 * microphone checks for. Renderers return DOM elements (no innerHTML).
 */
const SVG_NS = 'http://www.w3.org/2000/svg';
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const STANDARD_MIDI = [40, 45, 50, 55, 59, 64]; // E2 A2 D3 G3 B3 E4, low → high

function svg(tag, attrs = {}, children = []) {
  const el = document.createElementNS(SVG_NS, tag);
  Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, String(v)));
  children.forEach((c) => el.append(c));
  return el;
}

/** Note names a voicing sounds, low string first. Muted strings are skipped. */
export function voicingNotes(voicing) {
  return (voicing || []).map((fret, i) => (fret === null || fret === undefined || fret < 0 ? null : NOTE_NAMES[(STANDARD_MIDI[i] + fret) % 12])).filter(Boolean);
}

export function chordTones(info) {
  if (!info) return [];
  const root = NOTE_NAMES.indexOf(info.root);
  if (root < 0) return [];
  const intervals = info.quality === 'minor' ? [0, 3, 7] : [0, 4, 7];
  return intervals.map((n) => NOTE_NAMES[(root + n) % 12]);
}

/* ---------------- guitar ---------------- */
export function fretboardDiagram(name, voicing, { compact = false } = {}) {
  const w = 96, h = 118, left = 16, top = 26, gx = 13, gy = 17, frets = 4;
  const root = svg('svg', { viewBox: `0 0 ${w} ${h}`, class: 'chord-svg', role: 'img', 'aria-label': `${name} chord shape` });
  root.append(svg('title', {}, [document.createTextNode(`${name}: ${voicingNotes(voicing).join(' ')}`)]));
  // nut + frets
  root.append(svg('line', { x1: left, y1: top, x2: left + gx * 5, y2: top, class: 'nut' }));
  for (let f = 1; f <= frets; f += 1) root.append(svg('line', { x1: left, y1: top + gy * f, x2: left + gx * 5, y2: top + gy * f, class: 'fret' }));
  for (let s = 0; s < 6; s += 1) root.append(svg('line', { x1: left + gx * s, y1: top, x2: left + gx * s, y2: top + gy * frets, class: 'string' }));
  voicing.forEach((fret, s) => {
    const x = left + gx * s;
    if (fret === null || fret < 0) {
      const t = svg('text', { x, y: top - 9, class: 'mark', 'text-anchor': 'middle' });
      t.textContent = '×';
      root.append(t);
    } else if (fret === 0) {
      root.append(svg('circle', { cx: x, cy: top - 12, r: 3.6, class: 'open' }));
    } else if (fret <= frets) {
      root.append(svg('circle', { cx: x, cy: top + gy * (fret - 0.5), r: 5.2, class: 'dot' }));
    }
  });
  if (!compact) {
    const label = svg('text', { x: w / 2, y: h - 4, class: 'cname', 'text-anchor': 'middle' });
    label.textContent = name;
    root.append(label);
  }
  return root;
}

/* ---------------- piano ---------------- */
export function pianoDiagram(name, info) {
  const tones = new Set(chordTones(info));
  const whites = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
  const blackAt = { 'C#': 0, 'D#': 1, 'F#': 3, 'G#': 4, 'A#': 5 };
  const kw = 13, w = kw * 7 + 4, h = 70;
  const root = svg('svg', { viewBox: `0 0 ${w} ${h + 26}`, class: 'chord-svg piano', role: 'img', 'aria-label': `${name} piano chord` });
  root.append(svg('title', {}, [document.createTextNode(`${name}: ${[...tones].join(' ')}`)]));
  whites.forEach((n, i) => root.append(svg('rect', { x: 2 + i * kw, y: 6, width: kw, height: h, class: tones.has(n) ? 'key on' : 'key' })));
  Object.entries(blackAt).forEach(([n, i]) => root.append(svg('rect', { x: 2 + (i + 1) * kw - 4, y: 6, width: 8, height: 42, class: tones.has(n) ? 'bkey on' : 'bkey' })));
  const label = svg('text', { x: w / 2, y: h + 20, class: 'cname', 'text-anchor': 'middle' });
  label.textContent = name;
  root.append(label);
  return root;
}

/* ---------------- bass / generic ---------------- */
export function noteChips(name, info) {
  const wrap = document.createElement('div');
  wrap.className = 'note-chips';
  const tones = chordTones(info);
  [['Root', tones[0]], ['Fifth', tones[2]]].forEach(([label, note]) => {
    if (!note) return;
    const chip = document.createElement('span');
    chip.className = 'note-chip';
    chip.textContent = `${label} ${note}`;
    wrap.append(chip);
  });
  const title = document.createElement('b');
  title.textContent = name;
  wrap.prepend(title);
  return wrap;
}

/**
 * One diagram card for a chord, chosen by the active instrument's `diagram`
 * type. `getInfo(name)` must return the engine definition or null.
 */
export function chordCard(name, instrument, getInfo, { compact = false } = {}) {
  const info = getInfo(name);
  const card = document.createElement('figure');
  card.className = 'chord-card';
  card.dataset.chord = name;
  if (!info) {
    const miss = document.createElement('div');
    miss.className = 'chord-missing';
    miss.textContent = name;
    const note = document.createElement('figcaption');
    note.textContent = 'No verified shape';
    card.append(miss, note);
    return card;
  }
  const type = instrument ? instrument.diagram : 'fretboard';
  const voicing = info.voicings?.[0];
  let art;
  if (type === 'keys') art = pianoDiagram(name, info);
  else if (type === 'notes') art = noteChips(name, info);
  else if (type === 'fretboard') art = fretboardDiagram(name, voicing, { compact });
  else {
    art = document.createElement('div');
    art.className = 'chord-missing';
    art.textContent = name;
  }
  card.append(art);
  const cap = document.createElement('figcaption');
  cap.textContent = type === 'fretboard' ? voicingNotes(voicing).join(' · ')
    : type ? chordTones(info).join(' · ') : 'Chord reference only';
  card.append(cap);
  return card;
}
