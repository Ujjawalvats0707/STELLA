/*
 * STELLA catalog — pure data, no DOM. Imported by app.js, the browser modules
 * and server.js (so the assistant sees the same catalog the UI does).
 *
 * Every chord sheet here is either a public-domain traditional song or an
 * original practice drill. Chords are limited to what audioEngine.js can
 * verify through the microphone: C G D A E Am Em Dm.
 */

/* ------------------------------------------------------------------ */
/* Instruments — add an entry here and the whole app picks it up.      */
/* status: 'available' = full support, 'preview' = sheets/library/AI   */
/*         but no live microphone checking, 'future' = not selectable. */
/* diagram: which chord-diagram renderer in diagrams.js to use.        */
/* ------------------------------------------------------------------ */
export const INSTRUMENTS = Object.freeze({
  guitar: { id: 'guitar', name: 'Guitar', glyph: '♫', status: 'available', diagram: 'fretboard', livePractice: true, tuner: true,
    tagline: 'Live chord checking and a six-string tuner.' },
  piano: { id: 'piano', name: 'Piano', glyph: '♪', status: 'preview', diagram: 'keys', livePractice: false, tuner: false,
    tagline: 'Chord sheets and keyboard diagrams. Live checking is not built yet.' },
  bass: { id: 'bass', name: 'Bass', glyph: '♩', status: 'preview', diagram: 'notes', livePractice: false, tuner: false,
    tagline: 'Chord sheets with root and fifth notes. Live checking is not built yet.' },
  drums: { id: 'drums', name: 'Drums', glyph: '◉', status: 'preview', diagram: null, livePractice: false, tuner: false,
    tagline: 'Tempo practice with the metronome. Rhythm detection is not built yet.' },
  ukulele: { id: 'ukulele', name: 'Ukulele', glyph: '♬', status: 'future', diagram: null, livePractice: false, tuner: false, tagline: 'Planned.' },
  violin: { id: 'violin', name: 'Violin', glyph: '♬', status: 'future', diagram: null, livePractice: false, tuner: false, tagline: 'Planned.' },
  voice: { id: 'voice', name: 'Voice', glyph: '♬', status: 'future', diagram: null, livePractice: false, tuner: false, tagline: 'Planned.' }
});
export const DEFAULT_INSTRUMENT = 'guitar';
export const selectableInstruments = () => Object.values(INSTRUMENTS).filter((i) => i.status !== 'future');

export const LEVELS = Object.freeze([
  { id: 'beginner', name: 'Beginner', blurb: 'New to the instrument, or learning first chords.' },
  { id: 'intermediate', name: 'Intermediate', blurb: 'Comfortable with open chords and changes.' },
  { id: 'advanced', name: 'Advanced', blurb: 'Looking for speed, accuracy and repertoire.' }
]);

/* ------------------------------------------------------------------ */
/* Songs. `sections[].lines` use [Chord]lyric markers (ChordPro style). */
/* `chords` (flat practice order) is derived from sections below.      */
/* ------------------------------------------------------------------ */
const PD = { type: 'public-domain', label: 'Public domain', note: 'Traditional song. Chord voicing is a simplified STELLA arrangement.' };
const ORIGINAL = { type: 'original', label: 'STELLA drill', note: 'Original practice exercise written for STELLA.' };

const RAW_SONGS = [
  {
    id: 'amazing-grace', title: 'Amazing Grace', artist: 'Traditional (John Newton, 1779)', bpm: 72, category: 'Beginner', style: 'Strumming', source: PD,
    description: 'A slow hymn in G: ideal for first G, C, D and Em changes.',
    sections: [
      { name: 'Verse 1', chords: ['G', 'C', 'G', 'Em', 'D', 'G', 'C', 'G', 'D', 'G'], lines: [
        '[G]Amazing grace, how [C]sweet the [G]sound',
        'That saved a [Em]wretch like [D]me',
        'I [G]once was lost, but [C]now am [G]found',
        'Was blind, but [D]now I [G]see'
      ] }
    ]
  },
  {
    id: 'scarborough-fair', title: 'Scarborough Fair', artist: 'Traditional (English ballad)', bpm: 84, category: 'Beginner', style: 'Fingerstyle', source: PD,
    description: 'A modal folk melody built on Am and G. Good for steady, gentle picking.',
    sections: [
      { name: 'Verse', chords: ['Am', 'G', 'Am', 'C', 'Am', 'G', 'Am'], lines: [
        '[Am]Are you going to [G]Scarborough [Am]Fair?',
        '[C]Parsley, sage, [Am]rosemary and [G]thyme [Am]'
      ] }
    ]
  },
  {
    id: 'greensleeves', title: 'Greensleeves', artist: 'Traditional (English, 16th century)', bpm: 96, category: 'Intermediate', style: 'Fingerstyle', source: PD,
    description: 'A classic minor-key progression that moves between Am, G and E.',
    sections: [
      { name: 'Verse', chords: ['Am', 'C', 'G', 'E', 'Am', 'C', 'G', 'E', 'Am'], lines: [
        '[Am]Alas, my [C]love, you [G]do me [E]wrong',
        'To [Am]cast me [C]off dis[G]cour[E]teous[Am]ly'
      ] },
      { name: 'Chorus', chords: ['C', 'G', 'Am', 'E', 'C', 'G', 'E', 'Am'], lines: [
        '[C]Greensleeves was [G]all my joy',
        '[Am]Greensleeves was my [E]delight',
        '[C]Greensleeves was my [G]heart of gold',
        'And [E]who but my lady [Am]Greensleeves'
      ] }
    ]
  },
  {
    id: 'oh-susanna', title: 'Oh! Susanna', artist: 'Stephen Foster (1848)', bpm: 108, category: 'Beginner', style: 'Strumming', source: PD,
    description: 'A bright campfire standard that rewards clean, quick G, D and C changes.',
    sections: [
      { name: 'Verse', chords: ['G', 'D', 'G', 'G', 'D', 'G'], lines: [
        'I [G]come from Ala[D]bama with my [G]banjo on my knee',
        "I'm [G]goin' to Louisi[D]ana, my [G]true love for to see"
      ] },
      { name: 'Chorus', chords: ['C', 'G', 'D', 'G', 'D', 'G'], lines: [
        'Oh, [C]Susanna, [G]oh, don’t you [D]cry for me',
        'For I [G]come from Ala[D]bama with my [G]banjo on my knee'
      ] }
    ]
  },
  {
    id: 'down-in-the-valley', title: 'Down in the Valley', artist: 'Traditional (American folk)', bpm: 80, category: 'Beginner', style: 'Strumming', source: PD,
    description: 'Two chords, one beautiful tune. A gentle way to learn G and D.',
    sections: [
      { name: 'Verse', chords: ['G', 'D', 'D', 'G', 'D', 'G'], lines: [
        '[G]Down in the valley, [D]valley so low',
        '[D]Hang your head [G]over, hear the [D]wind [G]blow'
      ] }
    ]
  }
];

/* Drills. `focus` drives the dashboard's recommended exercises. */
const RAW_EXERCISES = [
  { id: 'drill-open-warmup', title: 'Open chord warm-up', bpm: 70, level: 'beginner', focus: ['Em', 'Am', 'C', 'G'],
    description: 'Four friendly shapes, one chord per bar. Start every session here.', chords: ['Em', 'Am', 'C', 'G', 'Em', 'Am', 'C', 'G'] },
  { id: 'drill-em-am', title: 'Em ↔ Am switch', bpm: 66, level: 'beginner', focus: ['Em', 'Am'],
    description: 'The two minor shapes share their finger pattern. Learn to slide between them.', chords: ['Em', 'Am', 'Em', 'Am', 'Em', 'Am', 'Em', 'Am'] },
  { id: 'drill-g-c-d', title: 'G · C · D changes', bpm: 72, level: 'beginner', focus: ['G', 'C', 'D'],
    description: 'The three chords behind a huge share of folk and pop songs.', chords: ['G', 'C', 'D', 'G', 'G', 'C', 'D', 'G'] },
  { id: 'drill-d-a-e', title: 'D · A · E trio', bpm: 76, level: 'beginner', focus: ['D', 'A', 'E'],
    description: 'Another essential trio. Keep your fretting hand relaxed.', chords: ['D', 'A', 'E', 'A', 'D', 'A', 'E', 'E'] },
  { id: 'drill-minor-colours', title: 'Minor colours', bpm: 84, level: 'intermediate', focus: ['Am', 'Dm', 'E'],
    description: 'Am, Dm and E together give you the sound of countless minor-key tunes.', chords: ['Am', 'Dm', 'E', 'Am', 'Am', 'Dm', 'E', 'Am'] },
  { id: 'drill-quick-changes', title: 'Quick changes', bpm: 100, level: 'intermediate', focus: ['G', 'C', 'D', 'Em'],
    description: 'A faster loop for chord-change speed. Slow the tempo if shapes get messy.', chords: ['G', 'Em', 'C', 'D', 'G', 'Em', 'C', 'D'] },
  { id: 'drill-full-circuit', title: 'Eight-chord circuit', bpm: 92, level: 'advanced', focus: ['C', 'G', 'D', 'A', 'E', 'Am', 'Em', 'Dm'],
    description: 'Every chord STELLA can verify, in one loop. A proper accuracy test.', chords: ['C', 'G', 'D', 'A', 'E', 'Am', 'Em', 'Dm'] }
];

const flatten = (sections) => sections.flatMap((section) => section.chords);

export const SONGS = Object.freeze(RAW_SONGS.map((song) => Object.freeze({
  ...song, tuning: 'Standard', kind: 'catalog', chords: flatten(song.sections)
})));

export const EXERCISES = Object.freeze(RAW_EXERCISES.map((drill) => Object.freeze({
  id: drill.id, title: drill.title, artist: 'STELLA practice drill', bpm: drill.bpm, tuning: 'Standard',
  category: 'Exercise', style: 'Strumming', kind: 'exercise', level: drill.level, focus: drill.focus,
  description: drill.description, source: ORIGINAL,
  sections: [{ name: 'Drill', chords: drill.chords, lines: [] }], chords: drill.chords
})));

export const CATALOG = Object.freeze([...SONGS, ...EXERCISES]);

/* ------------------------------------------------------------------ */
/* Helpers shared by UI and server                                      */
/* ------------------------------------------------------------------ */
export function searchCatalog(query, extra = []) {
  const q = String(query || '').trim().toLowerCase();
  const pool = [...CATALOG, ...extra];
  if (!q) return pool;
  return pool.filter((song) => `${song.title} ${song.artist || ''} ${(song.chords || []).join(' ')} ${song.category || ''}`.toLowerCase().includes(q));
}

/** Legitimate third-party places to find chords for a song we do not carry. */
export function externalSourceLinks(title, artist = '') {
  const q = encodeURIComponent(`${title} ${artist}`.trim());
  return [
    { name: 'Ultimate Guitar', url: `https://www.ultimate-guitar.com/search.php?search_type=title&value=${q}`, note: 'User-submitted chords and tabs' },
    { name: 'Songsterr', url: `https://www.songsterr.com/?pattern=${q}`, note: 'Licensed, playable tablature' },
    { name: 'Chordify', url: `https://chordify.net/search/${q}`, note: 'Chords detected from the original recording' },
    { name: 'YouTube lessons', url: `https://www.youtube.com/results?search_query=${q}+lesson`, note: 'Video tutorials by teachers' }
  ];
}

/** A practice-ready copy of one section of a song. Id "songId#index" so progress is tracked per section. */
export function sectionSong(song, index) {
  const section = song.sections?.[index];
  if (!section || !song.sections || song.sections.length < 2) return song;
  return { ...song, id: `${song.id}#${index}`, baseId: song.id, title: `${song.title} · ${section.name}`, chords: [...section.chords], sections: [section] };
}

export const CHORD_TOKEN = /^[A-G][#b]?(?:maj|min|m|dim|aug|sus)?\d*(?:\/[A-G][#b]?)?$/;

/** Chord symbols found in a user's sheet: [Am] markers, or lines made only of chords. Order preserved. */
export function chordsInSheet(text) {
  return String(text || '').split(/\r?\n/).flatMap((line) => {
    const bracket = [...line.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1].trim());
    if (bracket.length) return bracket;
    const tokens = line.trim().split(/\s+/).filter(Boolean);
    return tokens.length && tokens.every((t) => CHORD_TOKEN.test(t)) ? tokens : [];
  });
}
