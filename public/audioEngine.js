/**
 * GUITARRR — audioEngine.js  (Phase 1: string tuner · Phase 2a: basic chords)
 * ============================================================================
 * Responsibility: microphone input, signal processing and pitch detection.
 * This file knows NOTHING about the DOM, the visualizer or app.js. It only
 * emits events; app.js (the central controller) decides what to do with them.
 *
 * Module system: ES module (`import { AudioEngine } from './audioEngine.js'`).
 * Load it from index.html with <script type="module" src="app.js"></script>.
 *
 * ----------------------------------------------------------------------------
 * QUICK START (what app.js will do later)
 * ----------------------------------------------------------------------------
 *   import { AudioEngine, EVENTS } from './audioEngine.js';
 *
 *   const audio = new AudioEngine();
 *   audio.on(EVENTS.AUDIO_READY,   (info)   => { ... });  // mic is live
 *   audio.on(EVENTS.NOTE_DETECTED, (note)   => { ... });  // ~25x/sec while a string rings
 *   audio.on(EVENTS.TUNING_STATUS, (status) => { ... });  // only when SHARP/FLAT/IN_TUNE (or string) changes
 *   audio.on(EVENTS.NO_INPUT,      (info)   => { ... });  // string stopped / silence / noise
 *   audio.on(EVENTS.AUDIO_ERROR,   (err)    => { ... });  // permission, device, context problems
 *
 *   await audio.init();                    // checks browser support (no permission prompt)
 *   startButton.onclick = () => audio.start();   // call from a user gesture!
 *   stopButton.onclick  = () => audio.stop();
 *
 * ----------------------------------------------------------------------------
 * PUBLIC API
 * ----------------------------------------------------------------------------
 *   new AudioEngine(options?)      Options override DEFAULT_CONFIG (see below).
 *   AudioEngine.isSupported()      static → boolean
 *   engine.init()                  → Promise<{supported, error?}>  (idempotent)
 *   engine.start({deviceId?})      → Promise<boolean>  true = listening.
 *                                    Never rejects: failures are reported via
 *                                    AUDIO_ERROR and a `false` result.
 *   engine.stop()                  → Promise<void>   (idempotent; releases mic + context)
 *   engine.destroy()               → Promise<void>   stop() + remove all listeners
 *   engine.on(event, cb)           → unsubscribe function
 *   engine.off(event, cb)
 *   engine.once(event, cb)         → unsubscribe function
 *   engine.setMode(mode)           'TUNER' (default) | 'CHORD'. Switch any time, even while listening.
 *   engine.getMode()
 *   engine.getChordLibrary()       → [{chord, name, root, quality}] chords the engine can recognise
 *   engine.getStatus()             → EngineStatus snapshot (includes `mode`)
 *   engine.getTuning()             → the active tuning definition
 *
 * ----------------------------------------------------------------------------
 * EVENT PAYLOADS
 * ----------------------------------------------------------------------------
 *  AUDIO_READY    { sampleRate, deviceLabel, tuning, timestamp }
 *  AUDIO_STOPPED  { reason: 'USER' | 'ERROR', timestamp }
 *
 *  NOTE_DETECTED  (DetectedNote)
 *     frequency        Hz, stabilised (median of recent frames), 2 decimals
 *     note             'E', 'F#', ...  (nearest chromatic note, equal temperament)
 *     octave           2, 3, ...       (scientific pitch notation, A4 = 440 Hz)
 *     noteName         'E2'
 *     noteFrequency    exact Hz of that nearest note
 *     centsFromNote    deviation from the nearest chromatic note (-50..+50)
 *     string           { number, note, octave, name, frequency } | null
 *                      The standard-tuning string the player is *trying* to tune
 *                      (nearest string within `stringMatchCents`), else null.
 *     centsFromString  deviation from that string's target frequency | null
 *     cents            the value tuning status is based on
 *                      (centsFromString if a string matched, else centsFromNote)
 *     status           'SHARP' | 'FLAT' | 'IN_TUNE'
 *     confidence       0..1  (1 - YIN aperiodicity, averaged over recent frames)
 *     rms              input level 0..1 (for a level meter)
 *     timestamp        ms since epoch
 *
 *  TUNING_STATUS  { status, cents, string, note, noteName, frequency,
 *                   targetFrequency, confidence, timestamp }
 *     Fired only on change of status or matched string, so the UI can react to
 *     transitions without diffing NOTE_DETECTED itself.
 *
 *  NO_INPUT       { reason: 'SILENCE' | 'UNRELIABLE' | 'SINGLE_NOTE', timestamp }
 *     Fired once when a previously detected note has been gone for `holdMs`.
 *     SILENCE    = below the level gate.
 *     UNRELIABLE = sound present but not a clean single pitch (noise, chord, mute).
 *
 *  CHORD_DETECTED (CHORD mode only; ~10x/sec while a chord rings)
 *     chord        'C' | 'G' | 'D' | 'A' | 'E' | 'Am' | 'Em' | 'Dm'   (key into CHORDS)
 *     name         'G major'
 *     root         'G'
 *     quality      'major' | 'minor'
 *     confidence   0..1   (match quality + margin over the runner-up chord)
 *     score        0..1   raw cosine similarity with the best template
 *     margin       score gap to the 2nd-best chord (small = ambiguous)
 *     candidates   top 3: [{chord, score}]
 *     chroma       12 values C..B, max = 1 (for visualisation)
 *     voicing      frets of the best-matching template [string6..string1], null = muted
 *     changed      true on the first report of a new chord
 *     rms, timestamp
 *
 *  AUDIO_FRAME    { mode, rms, frequency, confidence, result, timestamp, ... }   (diagnostics)
 *     Fired every analysis tick (~25x/sec), even when nothing is detected.
 *     result: 'SILENCE' (below level gate) | 'UNRELIABLE' (not cleanly pitched)
 *           | 'SETTLING' (pitch found, waiting for stability) | 'OK' (note reported).
 *     frequency/confidence are the RAW detector values (null when not computed).
 *     In CHORD mode, `detail` holds the rejection reason (TOO_FEW_PEAKS, SINGLE_NOTE,
 *     FEW_PITCH_CLASSES, NO_MATCH, AMBIGUOUS) and `candidates` the current top matches.
 *     Intended for test benches / level meters; the UI normally ignores it.
 *
 *  AUDIO_ERROR    { code, message, fatal, originalError? }
 *     Codes: UNSUPPORTED, PERMISSION_DENIED, NO_MICROPHONE, DEVICE_IN_USE,
 *            DEVICE_DISCONNECTED, CONTEXT_SUSPENDED, CONTEXT_ERROR,
 *            PROCESSING_ERROR, UNKNOWN.
 *     `fatal: true` means the engine has stopped itself and needs start() again.
 *
 * ----------------------------------------------------------------------------
 * SIGNAL CHAIN
 * ----------------------------------------------------------------------------
 *   mic → MediaStreamSource → high-pass → low-pass → AnalyserNode
 *                                                       │ (time-domain frames, polled)
 *                                          level gate (RMS, with hysteresis)
 *                                                       │
 *                                          YinDetector (f0 + confidence)
 *                                                       │
 *                                          PitchTracker (median + jump rejection)
 *                                                       │
 *                                          note / string / cents / status mapping
 *                                                       │
 *                                                    events
 *
 *   CHORD mode swaps the last three stages for:
 *   lowpass → AnalyserNode (16384-pt FFT) → spectral peaks → 12-bin chroma
 *           → cosine match against voicing templates → majority vote → CHORD_DETECTED
 *

 * The AnalyserNode is intentionally NOT connected to the speakers (that would
 * cause feedback).
 *
 * ----------------------------------------------------------------------------
 * EXTENSION POINTS
 * ----------------------------------------------------------------------------
 *  - Adding a chord = adding one entry to `CHORDS` (name, root, quality, voicings
 *    as fret arrays). Templates are generated from the active tuning, so alternate
 *    tunings work by passing a different `tuning` option.
 *  - `ChordDetector` keeps each template's per-string notes (voicing + tuning),
 *    which is the data needed later for missing/unwanted-string feedback.
 *  - Strumming/arpeggio recognition would sit on top of `_chordFrame()` (onset
 *    timing) — NOT implemented yet.
 *  - Tunings are plain data (`TUNINGS.STANDARD`: strings as MIDI numbers), so
 *    alternate tunings only need another definition object.
 *  - Events are a generic emitter; chord/strum events can be added to EVENTS.
 */

/* ========================================================================== */
/* Constants                                                                  */
/* ========================================================================== */

export const EVENTS = Object.freeze({
  AUDIO_READY: 'AUDIO_READY',
  AUDIO_STOPPED: 'AUDIO_STOPPED',
  NOTE_DETECTED: 'NOTE_DETECTED',
  CHORD_DETECTED: 'CHORD_DETECTED',
  TUNING_STATUS: 'TUNING_STATUS',
  NO_INPUT: 'NO_INPUT',
  AUDIO_FRAME: 'AUDIO_FRAME',
  AUDIO_ERROR: 'AUDIO_ERROR',
});

export const MODES = Object.freeze({
  TUNER: 'TUNER',
  CHORD: 'CHORD',
});

export const TUNING_STATES = Object.freeze({
  SHARP: 'SHARP',
  FLAT: 'FLAT',
  IN_TUNE: 'IN_TUNE',
});

/**
 * Tunings are data. Strings are stored as MIDI note numbers so target
 * frequencies are computed (not hardcoded) and stay consistent with the
 * reference pitch. Standard: E2 A2 D3 G3 B3 E4 = 82.41 110.00 146.83 196.00
 * 246.94 329.63 Hz at A4 = 440.
 */
export const TUNINGS = Object.freeze({
  STANDARD: Object.freeze({
    name: 'Standard',
    strings: Object.freeze([
      Object.freeze({ number: 6, midi: 40 }), // E2
      Object.freeze({ number: 5, midi: 45 }), // A2
      Object.freeze({ number: 4, midi: 50 }), // D3
      Object.freeze({ number: 3, midi: 55 }), // G3
      Object.freeze({ number: 2, midi: 59 }), // B3
      Object.freeze({ number: 1, midi: 64 }), // E4
    ]),
  }),
});

/**
 * Chord library. Voicings are frets for strings 6→1 (low E to high E);
 * null = muted/not played. They are open-position shapes, converted to notes
 * through the active tuning, so they also follow alternate tunings.
 * To add a chord later, add an entry here — no detector changes needed.
 */
export const CHORDS = Object.freeze({
  C:  { name: 'C major', root: 'C', quality: 'major', voicings: [[null, 3, 2, 0, 1, 0]] },
  G:  { name: 'G major', root: 'G', quality: 'major', voicings: [[3, 2, 0, 0, 0, 3], [3, 2, 0, 0, 3, 3]] },
  D:  { name: 'D major', root: 'D', quality: 'major', voicings: [[null, null, 0, 2, 3, 2]] },
  A:  { name: 'A major', root: 'A', quality: 'major', voicings: [[null, 0, 2, 2, 2, 0]] },
  E:  { name: 'E major', root: 'E', quality: 'major', voicings: [[0, 2, 2, 1, 0, 0]] },
  Am: { name: 'A minor', root: 'A', quality: 'minor', voicings: [[null, 0, 2, 2, 1, 0]] },
  Em: { name: 'E minor', root: 'E', quality: 'minor', voicings: [[0, 2, 2, 0, 0, 0]] },
  Dm: { name: 'D minor', root: 'D', quality: 'minor', voicings: [[null, null, 0, 2, 3, 1]] },
});

export const DEFAULT_CONFIG = Object.freeze({
  mode: MODES.TUNER,        // 'TUNER' | 'CHORD' (can be changed later with setMode)

  // --- Analysis timing / buffers ---
  fftSize: 4096,            // samples per analysis frame (~85 ms @ 48 kHz). Must be a power of 2.
  analysisIntervalMs: 40,   // how often a frame is analysed (~25 Hz)
  yinWindowSize: 2048,      // YIN integration window; 2048 covers >3 periods of low E

  // --- Pitch range searched (Hz) ---
  minFrequency: 60,         // below E2 (82 Hz) with room for drop tunings
  maxFrequency: 700,        // above the 12th fret of the high E string (659 Hz)

  // --- Input filtering ---
  highpassHz: 60,           // removes rumble / handling noise / DC drift
  lowpassHz: 1200,          // attenuates upper harmonics & hiss; keeps all fundamentals

  // --- Level gate (RMS, linear 0..1) with hysteresis ---
  // Kept low on purpose: thin strings (B3, E4) ring much quieter than wound ones,
  // especially on laptop mics. Noise rejection is mainly done by the YIN confidence
  // check (random noise is not periodic); this gate only skips true silence.
  rmsOpenThreshold: 0.004,  // signal must exceed this to start analysing
  rmsCloseThreshold: 0.002, // ...and may decay to this before the gate closes (notes ring out)

  // --- YIN ---
  yinThreshold: 0.15,       // standard YIN "absolute threshold" for picking the period
  minConfidence: 0.7,       // reject detections with confidence below this (= YIN dip > 0.3)

  // --- Stability tracking ---
  historySize: 7,           // frames kept for the median
  minStableFrames: 3,       // frames required before a note is reported
  jumpCents: 60,            // a frame further than this from the median is an outlier / new note
  jumpFramesToSwitch: 3,    // consecutive agreeing outlier frames needed to switch notes
  holdMs: 300,              // how long unreliable/silent input is tolerated before NO_INPUT

  // --- Tuning decision ---
  referencePitch: 440,      // A4 in Hz
  tuning: TUNINGS.STANDARD,
  inTuneCents: 5,           // |cents| <= this → IN_TUNE
  inTuneHysteresisCents: 3, // once IN_TUNE, stay IN_TUNE until |cents| > inTune + this
  stringMatchCents: 150,    // max distance from a string's target to treat it as "that string"

  // --- Chord recognition (CHORD mode) ---
  chordFftSize: 16384,         // ~340 ms window: needed to separate E2 (82 Hz) from F2 (87 Hz)
  chordIntervalMs: 100,        // how often the chord is re-analysed
  chordMinFrequency: 75,       // spectral band used for the chroma
  chordMaxFrequency: 1000,     // (the 1.2 kHz low-pass rolls off above this)
  chordPeakFloorRatio: 8,      // a spectral peak must exceed 8x the median bin...
  chordPeakRelThreshold: 0.03, // ...and 3% of the strongest peak
  chordMinPeaks: 4,            // fewer peaks than this is not a chord
  chordMinPitchClasses: 3,     // a triad has >= 3 distinct notes with real energy
  chordSingleNoteFraction: 0.85, // >= this share of peak energy on ONE harmonic series = single string
  chordMinScore: 0.8,          // minimum cosine similarity to accept a chord
  chordMinMargin: 0.02,        // minimum lead over the 2nd-best chord
  chordVoteWindow: 5,          // last N analyses are voted on...
  chordVotesNeeded: 3,         // ...a chord needs this many to be reported
});

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/* ========================================================================== */
/* Small pure helpers (no state, easy to test)                                */
/* ========================================================================== */

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, dp) => { const m = 10 ** dp; return Math.round(v * m) / m; };

/** Cents of frequency `a` relative to `b` (positive = a is sharper). */
export function centsBetween(a, b) {
  return 1200 * Math.log2(a / b);
}

export function midiToFrequency(midi, referencePitch = 440) {
  return referencePitch * 2 ** ((midi - 69) / 12);
}

function median(values) {
  const s = values.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function computeRms(buf) {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / buf.length);
}

/** Resolve a tuning definition into strings with note names and frequencies. */
function buildTuning(def, referencePitch) {
  return {
    name: def.name,
    strings: def.strings.map((s) => {
      const idx = ((s.midi % 12) + 12) % 12;
      const octave = Math.floor(s.midi / 12) - 1;
      return {
        number: s.number,
        note: NOTE_NAMES[idx],
        octave,
        name: `${NOTE_NAMES[idx]}${octave}`,
        midi: s.midi,
        frequency: midiToFrequency(s.midi, referencePitch),
      };
    }),
  };
}

/* ========================================================================== */
/* YinDetector — fundamental frequency estimation                             */
/* ========================================================================== */

/**
 * YIN pitch detector (de Cheveigné & Kawahara, 2002).
 *
 * Why YIN and not "loudest FFT peak": on guitar the 2nd/3rd harmonic is often
 * louder than the fundamental (especially on the wound low strings), so a peak
 * picker reports the wrong octave. YIN measures *periodicity in time* instead:
 * the lag at which the waveform best repeats itself is the period of the
 * fundamental, regardless of which harmonic carries the most energy.
 *
 * Steps:
 *  1. Difference function d(τ) = Σ (x[j] - x[j+τ])²
 *  2. Cumulative mean normalised difference d'(τ) = d(τ)·τ / Σ d — removes
 *     the bias towards small lags and gives a 0..1 "aperiodicity" value.
 *  3. Take the FIRST lag whose d' is below a threshold (and walk down to the
 *     local minimum). Choosing the first dip avoids subharmonic (octave-down)
 *     errors; confidence = 1 - d'(τ).
 *  4. Octave-up guard (guitar-specific, see _preferLongerPeriod).
 *  5. Parabolic interpolation around τ for sub-sample accuracy (needed:
 *     at 48 kHz one sample of lag ≈ 29 cents at 330 Hz).
 */
export class YinDetector {
  /**
   * @param {object} o
   * @param {number} o.minFrequency
   * @param {number} o.maxFrequency
   * @param {number} o.threshold      YIN absolute threshold (e.g. 0.15)
   * @param {number} o.windowSize     integration window in samples
   */
  constructor({ minFrequency, maxFrequency, threshold, windowSize }) {
    this.minFrequency = minFrequency;
    this.maxFrequency = maxFrequency;
    this.threshold = threshold;
    this.windowSize = windowSize;
    this._x = null;     // DC-removed copy of the frame
    this._cmnd = null;  // d'(τ)
  }

  /**
   * @param {Float32Array} samples
   * @param {number} sampleRate
   * @returns {{frequency:number, confidence:number}|null}
   */
  detect(samples, sampleRate) {
    const tauMax = Math.min(Math.ceil(sampleRate / this.minFrequency) + 1, samples.length >> 1);
    const tauMin = Math.max(2, Math.floor(sampleRate / this.maxFrequency));
    const W = Math.min(this.windowSize, samples.length - tauMax);
    if (W < tauMax || tauMin >= tauMax - 3) return null; // frame too short for this range

    if (!this._x || this._x.length !== samples.length) this._x = new Float32Array(samples.length);
    if (!this._cmnd || this._cmnd.length !== tauMax) this._cmnd = new Float32Array(tauMax);
    const x = this._x;
    const d = this._cmnd;

    // Remove DC offset so it doesn't masquerade as periodicity.
    const n = W + tauMax;
    let mean = 0;
    for (let i = 0; i < n; i++) mean += samples[i];
    mean /= n;
    for (let i = 0; i < n; i++) x[i] = samples[i] - mean;

    // Steps 1 + 2: difference function and its cumulative-mean normalisation.
    d[0] = 1;
    let running = 0;
    for (let tau = 1; tau < tauMax; tau++) {
      let sum = 0;
      for (let j = 0; j < W; j++) {
        const diff = x[j] - x[j + tau];
        sum += diff * diff;
      }
      running += sum;
      d[tau] = running > 0 ? (sum * tau) / running : 1;
    }

    // Step 3: first dip below threshold, then descend to its local minimum.
    let tau = -1;
    for (let t = tauMin; t < tauMax - 1; t++) {
      if (d[t] < this.threshold) {
        while (t + 1 < tauMax - 1 && d[t + 1] < d[t]) t++;
        tau = t;
        break;
      }
    }
    // No dip under the threshold: fall back to the global minimum. The caller's
    // confidence check will reject it if it is not clearly periodic.
    if (tau < 0) {
      tau = tauMin;
      for (let t = tauMin; t < tauMax - 1; t++) if (d[t] < d[tau]) tau = t;
    }

    // Step 4: octave-up guard.
    tau = this._preferLongerPeriod(d, tau, tauMax);

    // Step 5: parabolic interpolation on d'(τ).
    let refined = tau;
    if (tau > 1 && tau < tauMax - 1) {
      const a = d[tau - 1], b = d[tau], c = d[tau + 1];
      const denom = a - 2 * b + c;
      if (denom !== 0) refined = tau + clamp(0.5 * (a - c) / denom, -1, 1);
    }

    return {
      frequency: sampleRate / refined,
      confidence: clamp(1 - d[tau], 0, 1),
    };
  }

  /**
   * Guitar-specific octave-up guard.
   * If the 2nd harmonic dominates (weak fundamental, e.g. small phone mics on
   * the low E), the waveform repeats almost as well at half the true period, and
   * YIN's "first dip" lands one octave too high. In that case d'(2τ) is clearly
   * *better* than d'(τ). We only switch when:
   *   - d'(τ) is not already very clean (> 0.04): a clean fundamental has no
   *     reason to be second-guessed, which protects against noise-induced flips;
   *   - d'(2τ) is less than half of d'(τ) and under the YIN threshold;
   *   - 2τ is still inside the searched range.
   * These constants are heuristics — validate them with real recordings.
   */
  _preferLongerPeriod(d, tau, tauMax) {
    for (let pass = 0; pass < 2; pass++) {
      if (d[tau] <= 0.04) break;
      const t2 = tau * 2;
      if (t2 + 2 >= tauMax) break;
      let best = t2 - 2;
      for (let t = t2 - 2; t <= t2 + 2; t++) if (d[t] < d[best]) best = t;
      if (d[best] < d[tau] * 0.5 && d[best] < this.threshold) tau = best;
      else break;
    }
    return tau;
  }
}

/* ========================================================================== */
/* PitchTracker — stable readings across frames                               */
/* ========================================================================== */

/**
 * Turns noisy per-frame frequencies into a stable one.
 *  - Median of the last N frames (robust to single-frame glitches, unlike a mean).
 *  - A frame far from the median is an outlier: it is ignored unless several
 *    consecutive frames agree on the new pitch, which means a new note was played.
 *  - Nothing is reported until `minStableFrames` agreeing frames exist, which
 *    also skips the unstable pluck attack.
 */
class PitchTracker {
  constructor(cfg) {
    this.cfg = cfg;
    this.reset();
  }

  reset() {
    this.history = [];   // [{f, c}]
    this.pending = [];   // candidate new-note frames
  }

  /** @returns {{frequency:number, confidence:number}|null} stable estimate, or null if not yet stable */
  push(frequency, confidence) {
    const { historySize, minStableFrames, jumpCents, jumpFramesToSwitch } = this.cfg;
    const frame = { f: frequency, c: confidence };

    if (this.history.length > 0) {
      const ref = median(this.history.map((h) => h.f));
      if (Math.abs(centsBetween(frequency, ref)) > jumpCents) {
        // Outlier or new note. Require consecutive frames that agree with each other.
        if (this.pending.length > 0) {
          const pRef = median(this.pending.map((h) => h.f));
          if (Math.abs(centsBetween(frequency, pRef)) > jumpCents) this.pending = [];
        }
        this.pending.push(frame);
        if (this.pending.length < jumpFramesToSwitch) return null; // hold; don't report yet
        this.history = this.pending;
        this.pending = [];
      } else {
        this.pending = [];
        this.history.push(frame);
      }
    } else {
      this.history.push(frame);
    }

    if (this.history.length > historySize) this.history.shift();
    if (this.history.length < minStableFrames) return null;

    return {
      frequency: median(this.history.map((h) => h.f)),
      confidence: this.history.reduce((s, h) => s + h.c, 0) / this.history.length,
    };
  }
}

/* ========================================================================== */
/* ChordDetector — polyphonic matching for the basic open chords              */
/* ========================================================================== */

/**
 * Per-harmonic energy assumed for a plucked guitar string (amplitude, h = 1..6).
 * Used ONLY to synthesise templates. Square-rooted below so templates are on the
 * same compressed scale as the measured chroma (sqrt of peak magnitude).
 * These are typical values, not measured ones — validate with real recordings.
 */
const HARMONIC_WEIGHTS = [1, 0.7, 0.5, 0.35, 0.25, 0.2];

const pitchClassOf = (midi) => ((Math.round(midi) % 12) + 12) % 12;

/**
 * Chord recognition from one magnitude spectrum.
 *
 * Why chroma + templates (and not YIN): YIN assumes ONE pitch. A chord has up to
 * six, so we analyse the spectrum instead:
 *  1. Pick spectral peaks (with sub-bin interpolation) in the guitar band.
 *  2. Estimate the guitar's overall tuning offset and cancel it, so a guitar
 *     that is uniformly a bit sharp/flat still matches.
 *  3. Fold the peaks into a 12-bin chroma (C..B), octave-independent, each peak
 *     weighted by how close it sits to a semitone centre.
 *  4. Compare to a template per chord voicing. Templates are built from the
 *     voicing's actual strings INCLUDING their harmonics, so the harmonic
 *     leakage that real chords produce (e.g. the 3rd harmonic of A is E) is
 *     expected rather than treated as an error. Cosine similarity is the score.
 *  5. Single-string guard: one plucked string looks like a major chord through
 *     its harmonics (root + 5th + 3rd). If almost all the energy lies on a
 *     single harmonic series, we report SINGLE_NOTE instead of guessing.
 */
export class ChordDetector {
  /**
   * @param {object} cfg      engine config (chord* fields + referencePitch)
   * @param {object} tuning   resolved tuning ({strings:[{midi,...}]}, string 6 first)
   * @param {object} chords   chord library (default: CHORDS)
   */
  constructor(cfg, tuning, chords = CHORDS) {
    this.cfg = cfg;
    this.tuning = tuning;
    this.templates = [];
    for (const [label, def] of Object.entries(chords)) {
      for (const voicing of def.voicings) {
        this.templates.push({ label, def, voicing, ...this._buildTemplate(voicing) });
      }
    }
  }

  /** Public list of recognisable chords. */
  getLibrary() {
    const seen = new Set();
    const out = [];
    for (const t of this.templates) {
      if (seen.has(t.label)) continue;
      seen.add(t.label);
      out.push({ chord: t.label, name: t.def.name, root: t.def.root, quality: t.def.quality });
    }
    return out;
  }

  /** Expected chroma of a voicing, plus its per-string notes (kept for future per-string feedback). */
  _buildTemplate(voicing) {
    const { referencePitch, chordMaxFrequency } = this.cfg;
    const chroma = new Float64Array(12);
    const notes = [];
    voicing.forEach((fret, i) => {
      if (fret === null || fret === undefined) return;
      const string = this.tuning.strings[i];
      if (!string) return;
      const midi = string.midi + fret;
      const f0 = midiToFrequency(midi, referencePitch);
      notes.push({ string: string.number, midi, note: NOTE_NAMES[pitchClassOf(midi)], frequency: f0 });
      for (let h = 1; h <= HARMONIC_WEIGHTS.length; h++) {
        const f = f0 * h;
        if (f > chordMaxFrequency) break;
        const pc = pitchClassOf(69 + 12 * Math.log2(f / referencePitch));
        chroma[pc] += Math.sqrt(HARMONIC_WEIGHTS[h - 1]);
      }
    });
    return { chroma: normalise(chroma), notes };
  }

  /**
   * @param {Float32Array} spectrum  LINEAR magnitudes (frequencyBinCount bins, fftSize = 2x length)
   * @param {number} sampleRate
   * @returns {{ok:true, label:string, def:object, voicing:Array, score:number, margin:number,
   *            confidence:number, candidates:Array, chroma:number[]}
   *          |{ok:false, reason:string, candidates?:Array}}
   */
  detect(spectrum, sampleRate) {
    const c = this.cfg;
    const binHz = sampleRate / (spectrum.length * 2);
    const kMin = Math.max(2, Math.ceil(c.chordMinFrequency / binHz));
    const kMax = Math.min(spectrum.length - 2, Math.floor(c.chordMaxFrequency / binHz));
    if (kMax - kMin < 8) return { ok: false, reason: 'TOO_FEW_PEAKS' };

    // --- 1. Peak picking ---------------------------------------------------
    const band = Array.from(spectrum.subarray(kMin, kMax + 1)).sort((a, b) => a - b);
    const floor = band[band.length >> 1];            // median bin ≈ noise floor
    const top = band[band.length - 1];
    const threshold = Math.max(floor * c.chordPeakFloorRatio, top * c.chordPeakRelThreshold);

    let peaks = [];
    for (let k = kMin; k <= kMax; k++) {
      const m = spectrum[k];
      if (m > threshold && m > spectrum[k - 1] && m >= spectrum[k + 1]) {
        // Parabolic interpolation on log-magnitude → sub-bin frequency.
        const a = Math.log(spectrum[k - 1] + 1e-12), b = Math.log(m), d = Math.log(spectrum[k + 1] + 1e-12);
        const denom = a - 2 * b + d;
        const shift = denom !== 0 ? clamp(0.5 * (a - d) / denom, -0.5, 0.5) : 0;
        peaks.push({ f: (k + shift) * binHz, w: Math.sqrt(m) });
      }
    }
    peaks.sort((p, q) => q.w - p.w);
    peaks = peaks.slice(0, 40);
    if (peaks.length < c.chordMinPeaks) return { ok: false, reason: 'TOO_FEW_PEAKS' };

    // --- 2. Single-string guard -------------------------------------------
    if (this._explainedByOneNote(peaks) >= c.chordSingleNoteFraction) {
      return { ok: false, reason: 'SINGLE_NOTE' };
    }

    // --- 3. Global tuning offset (circular mean of deviations from semitones)
    const ref = c.referencePitch;
    let sx = 0, sy = 0;
    for (const p of peaks.slice(0, 16)) {
      const x = 69 + 12 * Math.log2(p.f / ref);
      const theta = (x - Math.round(x)) * 2 * Math.PI;  // one semitone = one full turn
      sx += p.w * Math.cos(theta);
      sy += p.w * Math.sin(theta);
    }
    const offsetSemitones = Math.atan2(sy, sx) / (2 * Math.PI);

    // --- 4. Chroma ---------------------------------------------------------
    const chroma = new Float64Array(12);
    const SIGMA = 0.30; // semitones: peaks further than ~30 cents off a note count little
    for (const p of peaks) {
      const x = 69 + 12 * Math.log2(p.f / ref) - offsetSemitones;
      const r = Math.round(x);
      const dev = (x - r) / SIGMA;
      chroma[((r % 12) + 12) % 12] += p.w * Math.exp(-0.5 * dev * dev);
    }
    const maxC = Math.max(...chroma);
    if (maxC <= 0) return { ok: false, reason: 'TOO_FEW_PEAKS' };
    let active = 0;
    for (const v of chroma) if (v >= 0.25 * maxC) active++;
    if (active < c.chordMinPitchClasses) return { ok: false, reason: 'FEW_PITCH_CLASSES' };
    const m = normalise(chroma);

    // --- 5. Template matching (best voicing per chord) -----------------------
    const bestByChord = new Map();
    for (const t of this.templates) {
      let dot = 0;
      for (let i = 0; i < 12; i++) dot += m[i] * t.chroma[i];
      const cur = bestByChord.get(t.label);
      if (!cur || dot > cur.score) bestByChord.set(t.label, { label: t.label, def: t.def, voicing: t.voicing, score: dot });
    }
    const ranked = Array.from(bestByChord.values()).sort((a, b) => b.score - a.score);
    const best = ranked[0];
    const second = ranked[1];
    const margin = second ? best.score - second.score : best.score;
    const candidates = ranked.slice(0, 3).map((r) => ({ chord: r.label, score: round(r.score, 3) }));

    if (best.score < c.chordMinScore) return { ok: false, reason: 'NO_MATCH', candidates };
    if (margin < c.chordMinMargin) return { ok: false, reason: 'AMBIGUOUS', candidates };

    // Confidence: how good the match is (60%) and how clearly it beats the runner-up (40%).
    const quality = clamp((best.score - c.chordMinScore) / (1 - c.chordMinScore), 0, 1);
    const lead = clamp(margin / 0.15, 0, 1);
    const maxM = Math.max(...m);
    return {
      ok: true,
      label: best.label,
      def: best.def,
      voicing: best.voicing,
      score: best.score,
      margin,
      confidence: 0.6 * quality + 0.4 * lead,
      candidates,
      chroma: Array.from(m, (v) => round(v / maxM, 3)),
    };
  }

  /**
   * Largest share of peak energy explained by ONE harmonic series (f0, 2f0, 3f0…).
   * Candidate f0s are the strongest peaks divided by 1..4. ~1.0 for a single string,
   * clearly lower for chords, whose notes are not harmonics of each other.
   */
  _explainedByOneNote(peaks) {
    const TOL_CENTS = 25;
    let total = 0;
    for (const p of peaks) total += p.w;
    let best = 0;
    for (const base of peaks.slice(0, 6)) {
      for (let k = 1; k <= 4; k++) {
        const f0 = base.f / k;
        if (f0 < 75 || f0 > 700) continue;
        let explained = 0;
        for (const p of peaks) {
          const n = Math.round(p.f / f0);
          if (n >= 1 && Math.abs(1200 * Math.log2(p.f / (n * f0))) <= TOL_CENTS) explained += p.w;
        }
        if (explained > best) best = explained;
      }
    }
    return best / total;
  }
}

function normalise(vec) {
  let n = 0;
  for (const v of vec) n += v * v;
  n = Math.sqrt(n) || 1;
  return Float64Array.from(vec, (v) => v / n);
}

/**
 * Majority vote over the last few analyses, so one odd frame (a strum transient,
 * a muted string) can't flip the reported chord.
 */
class ChordTracker {
  constructor(cfg) { this.cfg = cfg; this.reset(); }

  reset() { this.frames = []; this.lastLabel = null; }

  /** @param {object|null} result  a successful ChordDetector result, or null for a rejected frame */
  push(result) {
    const { chordVoteWindow, chordVotesNeeded } = this.cfg;
    this.frames.push(result);
    if (this.frames.length > chordVoteWindow) this.frames.shift();

    const counts = new Map();
    for (const f of this.frames) if (f) counts.set(f.label, (counts.get(f.label) || 0) + 1);
    let label = null, n = 0;
    for (const [l, c] of counts) if (c > n) { label = l; n = c; }
    if (label === null || n < chordVotesNeeded) return null;

    const agreeing = this.frames.filter((f) => f && f.label === label);
    const latest = agreeing[agreeing.length - 1];
    const avg = (key) => agreeing.reduce((s, f) => s + f[key], 0) / agreeing.length;
    const changed = label !== this.lastLabel;
    this.lastLabel = label;
    return { ...latest, score: avg('score'), margin: avg('margin'), confidence: avg('confidence'), changed };
  }
}

/* ========================================================================== */
/* AudioEngine                                                                */
/* ========================================================================== */

export class AudioEngine {
  /** @param {Partial<typeof DEFAULT_CONFIG>} [options] */
  constructor(options = {}) {
    this._cfg = { ...DEFAULT_CONFIG, ...options };
    this._tuning = buildTuning(this._cfg.tuning, this._cfg.referencePitch);

    this._detector = new YinDetector({
      minFrequency: this._cfg.minFrequency,
      maxFrequency: this._cfg.maxFrequency,
      threshold: this._cfg.yinThreshold,
      windowSize: this._cfg.yinWindowSize,
    });
    this._tracker = new PitchTracker(this._cfg);
    this._chordDetector = new ChordDetector(this._cfg, this._tuning);
    this._chordTracker = new ChordTracker(this._cfg);
    this._mode = this._cfg.mode === MODES.CHORD ? MODES.CHORD : MODES.TUNER;

    this._listeners = new Map();

    // Lifecycle: 'idle' | 'starting' | 'listening' | 'stopped' | 'error'
    this._state = 'idle';
    this._startPromise = null;
    this._lastError = null;
    this._initialised = false;

    // Web Audio resources (all released in _releaseResources)
    this._ctx = null;
    this._stream = null;
    this._track = null;
    this._nodes = [];
    this._analyser = null;
    this._buffer = null;
    this._chordAnalyser = null;
    this._spectrumDb = null;
    this._spectrum = null;
    this._timer = null;
    this._deviceLabel = null;

    // Per-session analysis state
    this._resetAnalysisState();

    // Bound handlers (so they can be removed)
    this._tick = this._tick.bind(this);
    this._onTrackEnded = this._onTrackEnded.bind(this);
    this._onContextStateChange = this._onContextStateChange.bind(this);
    this._onVisibilityChange = this._onVisibilityChange.bind(this);
  }

  /* ------------------------------------------------------------------ */
  /* Public API                                                         */
  /* ------------------------------------------------------------------ */

  static isSupported() {
    return typeof navigator !== 'undefined'
      && !!navigator.mediaDevices
      && typeof navigator.mediaDevices.getUserMedia === 'function'
      && typeof window !== 'undefined'
      && !!(window.AudioContext || window.webkitAudioContext);
  }

  /**
   * Checks the environment. Does NOT ask for microphone permission and does not
   * create an AudioContext (browsers only allow that after a user gesture).
   * @returns {Promise<{supported:boolean, error?:object}>}
   */
  async init() {
    if (this._initialised) return { supported: true };
    if (!AudioEngine.isSupported()) {
      const error = this._makeError(
        'UNSUPPORTED',
        'This browser does not support microphone capture with the Web Audio API.',
        true,
      );
      this._emitError(error);
      return { supported: false, error };
    }
    // getUserMedia is only exposed on secure origins (https:// or localhost).
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      const error = this._makeError(
        'UNSUPPORTED',
        'Microphone access requires a secure context (https:// or localhost).',
        true,
      );
      this._emitError(error);
      return { supported: false, error };
    }
    this._initialised = true;
    return { supported: true };
  }

  /**
   * Request the microphone and start analysing. Call from a user gesture
   * (click/tap) so the AudioContext is allowed to run.
   * @param {{deviceId?: string}} [opts]
   * @returns {Promise<boolean>} true if listening; false if it failed (AUDIO_ERROR was emitted)
   */
  start(opts = {}) {
    if (this._state === 'listening') return Promise.resolve(true);
    if (this._state === 'starting' && this._startPromise) return this._startPromise;
    this._startPromise = this._start(opts).finally(() => { this._startPromise = null; });
    return this._startPromise;
  }

  /** Stop listening and release the microphone and audio context. Safe to call repeatedly. */
  async stop() {
    await this._shutdown('USER');
  }

  /** Stop and remove all listeners. Call when the engine will never be used again. */
  async destroy() {
    await this._shutdown('USER');
    this._listeners.clear();
  }

  /** Subscribe to an event. @returns {() => void} unsubscribe function */
  on(event, callback) {
    if (typeof callback !== 'function') throw new TypeError('AudioEngine.on: callback must be a function');
    if (!this._listeners.has(event)) this._listeners.set(event, new Set());
    this._listeners.get(event).add(callback);
    return () => this.off(event, callback);
  }

  off(event, callback) {
    const set = this._listeners.get(event);
    if (set) set.delete(callback);
  }

  once(event, callback) {
    const unsubscribe = this.on(event, (payload) => { unsubscribe(); callback(payload); });
    return unsubscribe;
  }

  /**
   * Snapshot of the engine state.
   * @returns {{state:string, isListening:boolean, supported:boolean, sampleRate:number|null,
   *            contextState:string|null, deviceLabel:string|null, tuning:object, lastError:object|null}}
   */
  getStatus() {
    return {
      state: this._state,
      mode: this._mode,
      isListening: this._state === 'listening',
      supported: AudioEngine.isSupported(),
      sampleRate: this._ctx ? this._ctx.sampleRate : null,
      contextState: this._ctx ? this._ctx.state : null,
      deviceLabel: this._deviceLabel,
      tuning: this._tuning,
      lastError: this._lastError,
    };
  }

  getTuning() {
    return this._tuning;
  }

  /** Switch between 'TUNER' (single string) and 'CHORD'. Safe while listening. */
  setMode(mode) {
    if (mode !== MODES.TUNER && mode !== MODES.CHORD) {
      throw new RangeError(`AudioEngine.setMode: unknown mode "${mode}"`);
    }
    if (mode === this._mode) return;
    this._mode = mode;
    this._tracker.reset();
    this._chordTracker.reset();
    this._resetAnalysisState();
  }

  getMode() {
    return this._mode;
  }

  /** @returns {Array<{chord:string, name:string, root:string, quality:string}>} */
  getChordLibrary() {
    return this._chordDetector.getLibrary();
  }

  /* ------------------------------------------------------------------ */
  /* Start-up                                                           */
  /* ------------------------------------------------------------------ */

  async _start({ deviceId } = {}) {
    this._state = 'starting';
    this._lastError = null;

    const { supported } = await this.init();
    if (!supported) { this._state = 'error'; return false; }

    try {
      // 1. Microphone. All voice-oriented processing is OFF on purpose: echo
      //    cancellation, noise suppression and auto-gain distort pitch/level and
      //    can gate out sustained guitar notes.
      this._stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        },
        video: false,
      });
    } catch (err) {
      return this._failStart(this._translateMediaError(err));
    }

    // stop() may have been called while the permission prompt was open.
    if (this._state !== 'starting') {
      this._stopStreamTracks();
      return false;
    }

    try {
      this._track = this._stream.getAudioTracks()[0];
      if (!this._track) throw Object.assign(new Error('No audio track'), { name: 'NotFoundError' });
      this._deviceLabel = this._track.label || null;
      // Fires when the microphone is unplugged or revoked while running.
      this._track.addEventListener('ended', this._onTrackEnded);

      // 2. AudioContext (must be running to deliver samples).
      const Ctx = window.AudioContext || window.webkitAudioContext;
      this._ctx = new Ctx({ latencyHint: 'interactive' });
      this._ctx.addEventListener('statechange', this._onContextStateChange);
      document.addEventListener('visibilitychange', this._onVisibilityChange);

      if (this._ctx.state !== 'running') await this._ctx.resume();
      if (this._ctx.state !== 'running') {
        return this._failStart(this._makeError(
          'CONTEXT_SUSPENDED',
          'The audio context could not start. Click or tap the page and try again.',
          true,
        ));
      }

      // 3. Graph: source → high-pass → low-pass → analyser (never to destination).
      const source = this._ctx.createMediaStreamSource(this._stream);

      const highpass = this._ctx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = this._cfg.highpassHz;
      highpass.Q.value = 0.707;

      const lowpass = this._ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = this._cfg.lowpassHz;
      lowpass.Q.value = 0.707;

      const analyser = this._ctx.createAnalyser();
      analyser.fftSize = this._cfg.fftSize;
      analyser.smoothingTimeConstant = 0; // we want raw frames; time-domain data isn't smoothed anyway

      // Second analyser with a long window, used only in CHORD mode (spectrum).
      const chordAnalyser = this._ctx.createAnalyser();
      chordAnalyser.fftSize = this._cfg.chordFftSize;
      chordAnalyser.smoothingTimeConstant = 0;

      source.connect(highpass);
      highpass.connect(lowpass);
      lowpass.connect(analyser);
      lowpass.connect(chordAnalyser);

      this._nodes = [source, highpass, lowpass, analyser, chordAnalyser];
      this._analyser = analyser;
      this._buffer = new Float32Array(analyser.fftSize);
      this._chordAnalyser = chordAnalyser;
      this._spectrumDb = new Float32Array(chordAnalyser.frequencyBinCount);
      this._spectrum = new Float32Array(chordAnalyser.frequencyBinCount);
    } catch (err) {
      return this._failStart(this._makeError(
        'CONTEXT_ERROR',
        'Failed to set up the audio processing chain.',
        true,
        err,
      ));
    }

    // stop() may have been called during resume().
    if (this._state !== 'starting') {
      await this._releaseResources();
      return false;
    }

    // 4. Go.
    this._resetAnalysisState();
    this._tracker.reset();
    this._chordTracker.reset();
    this._state = 'listening';
    this._timer = setInterval(this._tick, this._cfg.analysisIntervalMs);

    this._emit(EVENTS.AUDIO_READY, {
      sampleRate: this._ctx.sampleRate,
      deviceLabel: this._deviceLabel,
      tuning: this._tuning,
      timestamp: Date.now(),
    });
    return true;
  }

  async _failStart(error) {
    await this._releaseResources();
    this._state = 'error';
    this._emitError(error);
    return false;
  }

  /* ------------------------------------------------------------------ */
  /* Analysis loop                                                      */
  /* ------------------------------------------------------------------ */

  _resetAnalysisState() {
    this._gateOpen = false;          // RMS gate (hysteresis)
    this._active = false;            // a note has been reported and not yet ended
    this._noInputSince = null;       // timestamp of first consecutive non-pitched frame
    this._lastStatusKey = null;      // for TUNING_STATUS change detection
    this._currentStatus = null;      // for IN_TUNE hysteresis
    this._processingErrorReported = false;
    this._lastChordTime = 0;         // throttles chord analysis
  }

  _tick() {
    if (this._state !== 'listening' || !this._analyser) return;
    try {
      this._analyser.getFloatTimeDomainData(this._buffer);
      const now = Date.now();
      const rms = computeRms(this._buffer);

      // Level gate with hysteresis: opens at rmsOpenThreshold, but a decaying
      // note may fall to rmsCloseThreshold before it closes.
      const threshold = this._gateOpen ? this._cfg.rmsCloseThreshold : this._cfg.rmsOpenThreshold;
      if (rms < threshold) {
        this._gateOpen = false;
        this._registerNoInput('SILENCE', now);
        this._emitFrame(rms, null, null, 'SILENCE', now);
        return;
      }
      this._gateOpen = true;

      if (this._mode === MODES.CHORD) { this._chordFrame(rms, now); return; }

      // Fundamental frequency.
      const result = this._detector.detect(this._buffer, this._ctx.sampleRate);
      if (!result || result.confidence < this._cfg.minConfidence) {
        this._registerNoInput('UNRELIABLE', now);
        this._emitFrame(rms, result ? result.frequency : null, result ? result.confidence : null, 'UNRELIABLE', now);
        return;
      }
      this._noInputSince = null;

      // Stabilise across frames.
      const stable = this._tracker.push(result.frequency, result.confidence);
      if (!stable) { // still settling (attack, or possible note change)
        this._emitFrame(rms, result.frequency, result.confidence, 'SETTLING', now);
        return;
      }

      this._active = true;
      this._reportNote(this._buildNote(stable.frequency, stable.confidence, rms, now));
      this._emitFrame(rms, result.frequency, result.confidence, 'OK', now);
    } catch (err) {
      if (!this._processingErrorReported) {
        this._processingErrorReported = true; // don't spam at 25 Hz
        this._emitError(this._makeError('PROCESSING_ERROR', 'Pitch analysis failed.', false, err));
      }
    }
  }

  /** One CHORD-mode analysis step (called from _tick once the level gate is open). */
  _chordFrame(rms, now) {
    if (now - this._lastChordTime < this._cfg.chordIntervalMs) return;
    this._lastChordTime = now;

    // AnalyserNode returns dB; convert to linear magnitude (10^(dB/20)). -Infinity → 0.
    this._chordAnalyser.getFloatFrequencyData(this._spectrumDb);
    const db = this._spectrumDb, lin = this._spectrum;
    for (let i = 0; i < db.length; i++) lin[i] = Math.exp(db[i] * 0.11512925464970229);

    const r = this._chordDetector.detect(lin, this._ctx.sampleRate);
    if (!r.ok) {
      this._chordTracker.push(null);
      this._registerNoInput(r.reason === 'SINGLE_NOTE' ? 'SINGLE_NOTE' : 'UNRELIABLE', now);
      this._emitFrame(rms, null, null, 'UNRELIABLE', now, { detail: r.reason, candidates: r.candidates || null });
      return;
    }
    this._noInputSince = null;

    const stable = this._chordTracker.push(r);
    if (!stable) {
      this._emitFrame(rms, null, null, 'SETTLING', now, { detail: r.label, candidates: r.candidates });
      return;
    }

    this._active = true;
    this._emit(EVENTS.CHORD_DETECTED, {
      chord: stable.label,
      name: stable.def.name,
      root: stable.def.root,
      quality: stable.def.quality,
      confidence: round(stable.confidence, 3),
      score: round(stable.score, 3),
      margin: round(stable.margin, 3),
      candidates: stable.candidates,
      chroma: stable.chroma,
      voicing: stable.voicing,
      changed: stable.changed,
      rms: round(rms, 4),
      timestamp: now,
    });
    this._emitFrame(rms, null, null, 'OK', now, { detail: stable.label, candidates: stable.candidates });
  }

  /** Diagnostics only; skipped entirely when nobody is listening. */
  _emitFrame(rms, frequency, confidence, result, timestamp, extra = {}) {
    const set = this._listeners.get(EVENTS.AUDIO_FRAME);
    if (!set || set.size === 0) return;
    this._emit(EVENTS.AUDIO_FRAME, {
      mode: this._mode,
      ...extra,
      rms: round(rms, 4),
      frequency: frequency === null ? null : round(frequency, 2),
      confidence: confidence === null ? null : round(confidence, 3),
      result,
      timestamp,
    });
  }

  /** Called for every frame that is silent or not cleanly pitched. */
  _registerNoInput(reason, now) {
    if (this._noInputSince === null) this._noInputSince = now;
    if (now - this._noInputSince < this._cfg.holdMs) return; // brief dropouts are tolerated

    this._tracker.reset();
    this._chordTracker.reset();
    this._currentStatus = null;
    this._lastStatusKey = null;
    if (this._active) {
      this._active = false;
      this._emit(EVENTS.NO_INPUT, { reason, timestamp: now });
    }
  }

  /* ------------------------------------------------------------------ */
  /* Note / string / cents / status mapping                             */
  /* ------------------------------------------------------------------ */

  _buildNote(frequency, confidence, rms, timestamp) {
    const { referencePitch, stringMatchCents } = this._cfg;

    // Nearest chromatic note (equal temperament).
    const midi = Math.round(69 + 12 * Math.log2(frequency / referencePitch));
    const noteFrequency = midiToFrequency(midi, referencePitch);
    const centsFromNote = centsBetween(frequency, noteFrequency);
    const noteIndex = ((midi % 12) + 12) % 12;
    const octave = Math.floor(midi / 12) - 1;
    const note = NOTE_NAMES[noteIndex];

    // Nearest expected string. Matched by distance to the string, independent of
    // the nearest chromatic note, so a badly detuned string (e.g. 120 cents flat)
    // is still attributed to the right string.
    let nearest = null;
    let nearestAbs = Infinity;
    for (const s of this._tuning.strings) {
      const abs = Math.abs(centsBetween(frequency, s.frequency));
      if (abs < nearestAbs) { nearestAbs = abs; nearest = s; }
    }
    const matched = nearest && nearestAbs <= stringMatchCents ? nearest : null;
    const centsFromString = matched ? centsBetween(frequency, matched.frequency) : null;

    const cents = matched ? centsFromString : centsFromNote;
    const status = this._computeStatus(cents);

    return {
      frequency: round(frequency, 2),
      note,
      octave,
      noteName: `${note}${octave}`,
      noteFrequency: round(noteFrequency, 2),
      centsFromNote: round(centsFromNote, 1),
      string: matched
        ? { number: matched.number, note: matched.note, octave: matched.octave, name: matched.name, frequency: round(matched.frequency, 2) }
        : null,
      centsFromString: matched ? round(centsFromString, 1) : null,
      cents: round(cents, 1),
      status,
      confidence: round(confidence, 3),
      rms: round(rms, 4),
      timestamp,
    };
  }

  /** SHARP / FLAT / IN_TUNE with hysteresis so the indicator doesn't flicker at the boundary. */
  _computeStatus(cents) {
    const { inTuneCents, inTuneHysteresisCents } = this._cfg;
    const limit = this._currentStatus === TUNING_STATES.IN_TUNE
      ? inTuneCents + inTuneHysteresisCents
      : inTuneCents;
    const status = Math.abs(cents) <= limit
      ? TUNING_STATES.IN_TUNE
      : (cents > 0 ? TUNING_STATES.SHARP : TUNING_STATES.FLAT);
    this._currentStatus = status;
    return status;
  }

  _reportNote(note) {
    this._emit(EVENTS.NOTE_DETECTED, note);

    // TUNING_STATUS only on change of status or target string.
    const key = `${note.status}|${note.string ? note.string.number : 'none'}`;
    if (key !== this._lastStatusKey) {
      this._lastStatusKey = key;
      this._emit(EVENTS.TUNING_STATUS, {
        status: note.status,
        cents: note.cents,
        string: note.string,
        note: note.note,
        noteName: note.noteName,
        frequency: note.frequency,
        targetFrequency: note.string ? note.string.frequency : note.noteFrequency,
        confidence: note.confidence,
        timestamp: note.timestamp,
      });
    }
  }

  /* ------------------------------------------------------------------ */
  /* Device / context events                                            */
  /* ------------------------------------------------------------------ */

  _onTrackEnded() {
    // Microphone unplugged, permission revoked, or taken by another app.
    if (this._state !== 'listening' && this._state !== 'starting') return;
    this._emitError(this._makeError(
      'DEVICE_DISCONNECTED',
      'The microphone was disconnected or its access was revoked.',
      true,
    ));
    this._shutdown('ERROR');
  }

  _onContextStateChange() {
    if (!this._ctx || this._state !== 'listening') return;
    // 'suspended' (tab throttling, autoplay policy) or 'interrupted' (iOS calls/Siri)
    if (this._ctx.state === 'suspended' || this._ctx.state === 'interrupted') this._tryResume();
  }

  _onVisibilityChange() {
    if (document.visibilityState === 'visible' && this._state === 'listening') this._tryResume();
  }

  async _tryResume() {
    if (!this._ctx || this._ctx.state === 'running') return;
    try {
      await this._ctx.resume();
    } catch (err) {
      this._emitError(this._makeError(
        'CONTEXT_SUSPENDED',
        'Audio was paused by the browser. Click or tap the page to resume.',
        false,
        err,
      ));
    }
  }

  /* ------------------------------------------------------------------ */
  /* Shutdown / resource release                                        */
  /* ------------------------------------------------------------------ */

  async _shutdown(reason) {
    const wasActive = this._state === 'listening' || this._state === 'starting';
    if (this._state !== 'error') this._state = 'stopped';
    await this._releaseResources();
    if (wasActive) this._emit(EVENTS.AUDIO_STOPPED, { reason, timestamp: Date.now() });
  }

  _stopStreamTracks() {
    if (this._track) this._track.removeEventListener('ended', this._onTrackEnded);
    if (this._stream) this._stream.getTracks().forEach((t) => t.stop()); // turns the browser's mic indicator off
    this._stream = null;
    this._track = null;
  }

  async _releaseResources() {
    if (this._timer !== null) { clearInterval(this._timer); this._timer = null; }

    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this._onVisibilityChange);
    }

    for (const node of this._nodes) {
      try { node.disconnect(); } catch (_) { /* already disconnected */ }
    }
    this._nodes = [];
    this._analyser = null;
    this._buffer = null;
    this._chordAnalyser = null;
    this._spectrumDb = null;
    this._spectrum = null;

    this._stopStreamTracks();

    if (this._ctx) {
      const ctx = this._ctx;
      this._ctx = null;
      ctx.removeEventListener('statechange', this._onContextStateChange);
      try { if (ctx.state !== 'closed') await ctx.close(); } catch (_) { /* ignore */ }
    }

    this._deviceLabel = null;
    this._tracker.reset();
    this._chordTracker.reset();
    this._resetAnalysisState();
  }

  /* ------------------------------------------------------------------ */
  /* Errors & events                                                    */
  /* ------------------------------------------------------------------ */

  _makeError(code, message, fatal, originalError) {
    const error = { code, message, fatal };
    if (originalError) error.originalError = originalError;
    return error;
  }

  _translateMediaError(err) {
    switch (err && err.name) {
      case 'NotAllowedError':
      case 'SecurityError':
      case 'PermissionDeniedError':
        return this._makeError('PERMISSION_DENIED',
          'Microphone permission was denied. Allow microphone access in your browser settings and try again.', true, err);
      case 'NotFoundError':
      case 'DevicesNotFoundError':
      case 'OverconstrainedError':
        return this._makeError('NO_MICROPHONE',
          'No microphone was found. Connect one and try again.', true, err);
      case 'NotReadableError':
      case 'TrackStartError':
      case 'AbortError':
        return this._makeError('DEVICE_IN_USE',
          'The microphone is unavailable. It may be in use by another application.', true, err);
      default:
        return this._makeError('UNKNOWN', 'Could not access the microphone.', true, err);
    }
  }

  _emitError(error) {
    this._lastError = error;
    this._emit(EVENTS.AUDIO_ERROR, error);
  }

  _emit(event, payload) {
    const set = this._listeners.get(event);
    if (!set) return;
    for (const cb of Array.from(set)) {
      try { cb(payload); } catch (err) {
        // A faulty listener in app.js must never break the audio loop.
        console.error(`[AudioEngine] listener for ${event} threw:`, err);
      }
    }
  }
}

export default AudioEngine;
