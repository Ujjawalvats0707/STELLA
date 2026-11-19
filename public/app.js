/*
 * STELLA — central application controller
 * Vanilla browser ES module. The visualizer owns canvas rendering; audioEngine.js
 * owns microphone capture and recognition. This file coordinates the two, and
 * announces what happens through `stella:*` DOM events so the account, dashboard,
 * song and assistant modules in ./stella/ never need to touch the audio code.
 */
import { CATALOG } from './stella/catalog.js';

const STORAGE_KEYS = Object.freeze({
  preferences: 'stella.preferences.v1',
  library: 'stella.library.v1',
  stats: 'stella.practice-stats.v1'
});

const DEFAULT_PREFERENCES = Object.freeze({
  reducedMotion: false,
  soundFeedback: true,
  micSensitivity: 68,
  detectionTolerance: 'balanced',
  defaultMode: 'beginner'
});

const TIMING_PRESETS = Object.freeze({
  strict: { perfectMs: 180, acceptableMs: 500, lateMs: 900 },
  balanced: { perfectMs: 250, acceptableMs: 800, lateMs: 1200 },
  relaxed: { perfectMs: 400, acceptableMs: 1000, lateMs: 1500 }
});

// Public-domain songs and original drills (see stella/catalog.js).
const SAMPLE_SONGS = CATALOG;


const state = {
  mode: 'beginner',
  audioMode: 'CHORD',
  currentSong: null,
  currentChordIndex: -1,
  currentChord: null,
  nextChord: null,
  expectedChord: null,
  expectedVoicing: null,
  isWaitingForChord: false,
  checkpointToken: null,
  checkpointTimestamp: null,
  checkpointExpired: false,
  lastDetectionTimestamp: null,
  lastDetectionChord: null,
  lastTimingClassification: 'NO_INPUT',
  microphoneConnected: false,
  audioReady: false,
  audioStarting: false,
  visualizerReady: false,
  isPlaying: false,
  bpm: 92,
  playbackSpeed: 1,
  volume: 0.72,
  mistakes: 0,
  attempts: 0,
  correctChords: 0,
  currentStreak: 0,
  bestStreak: 0,
  accuracy: 0,
  practiceSeconds: 0,
  dailyPractice: {},
  metronomeEnabled: true,
  countInEnabled: false,
  countInActive: false,
  tunerActive: false,
  tunerNote: null,
  lastAudioError: null,
  preferences: { ...DEFAULT_PREFERENCES },
  library: { favorites: [], customSongs: [], recentlyPlayed: [] },
  activeLibraryTab: 'recently',
  discoverFilter: 'all',
  lastStatsSavedAt: 0
};

const dom = {
  sidebar: document.getElementById('sidebar'),
  menuToggle: document.getElementById('menuToggle'),
  pageTitle: document.getElementById('pageTitle'),
  navItems: [...document.querySelectorAll('[data-section]')],
  panels: [...document.querySelectorAll('[data-panel]')],
  searchInputs: [...document.querySelectorAll('[data-hook="song-search"]')],
  searchResults: document.querySelector('[data-hook="search-results"]'),
  library: document.querySelector('[data-hook="library"]'),
  librarySearch: document.querySelector('.mini-search input'),
  compose: document.querySelector('[data-hook="compose"]'),
  composeTitle: document.getElementById('songTitleInput'),
  composeBpm: document.getElementById('composeBpm'),
  buildPracticeButton: document.getElementById('buildPracticeButton'),
  fileInput: document.getElementById('chordFileInput'),
  dropzone: document.querySelector('.dropzone'),
  beginnerMode: document.getElementById('beginnerMode'),
  proMode: document.getElementById('proMode'),
  playButton: document.getElementById('playButton'),
  restartButton: document.getElementById('restartButton'),
  previousChord: document.getElementById('previousChord'),
  nextChordButton: document.getElementById('nextChord'),
  bpmSlider: document.getElementById('bpmSlider'),
  bpmDisplay: document.getElementById('bpmDisplay'),
  speedSelector: document.getElementById('speedSelector'),
  volumeSlider: document.getElementById('volumeSlider'),
  metronomeToggle: document.getElementById('metronomeToggle'),
  countInToggle: document.getElementById('countInToggle'),
  pauseMessage: document.getElementById('pauseMessage'),
  expectedChord: document.getElementById('expectedChord'),
  currentChord: document.getElementById('currentChord'),
  nextChordLabel: document.getElementById('nextChordLabel'),
  feedbackChip: document.getElementById('feedbackChip'),
  chordFeedback: document.getElementById('chordFeedback'),
  feedbackStatus: document.getElementById('feedbackStatus'),
  feedbackDetail: document.getElementById('feedbackDetail'),
  micButton: document.getElementById('micButton'),
  tunerMicButton: document.getElementById('tunerMicButton'),
  micStatus: document.getElementById('micStatus'),
  playedTime: document.getElementById('playedTime'),
  totalTime: document.getElementById('totalTime'),
  telemetryProgress: document.getElementById('telemetryProgress'),
  telemetryPercent: document.getElementById('telemetryPercent'),
  mistakeCount: document.getElementById('mistakeCount'),
  accuracyValue: document.getElementById('accuracyValue'),
  accuracyLabel: document.getElementById('accuracyLabel'),
  streakCount: document.getElementById('streakCount'),
  tunerNote: document.querySelector('.note-readout'),
  tunerFrequency: document.querySelector('.hz'),
  tunerNeedle: document.querySelector('.needle b'),
  tunerStatus: document.getElementById('tunerStatus'),
  tunerConnection: document.querySelector('.connection-badge'),
  songTitle: document.getElementById('songTitle'),
  songArtist: document.getElementById('songArtist'),
  songTempoMeta: document.getElementById('songTempoMeta'),
  songTuningMeta: document.getElementById('songTuningMeta'),
  songLengthMeta: document.getElementById('songLengthMeta'),
  reducedMotionToggle: document.getElementById('reducedMotionToggle'),
  soundFeedbackToggle: document.getElementById('soundFeedbackToggle'),
  micSensitivitySlider: document.getElementById('micSensitivitySlider'),
  detectionTolerance: document.getElementById('detectionTolerance'),
  statsPracticeTime: document.getElementById('statsPracticeTime'),
  statsAccuracyValue: document.getElementById('statsAccuracyValue'),
  statsVerified: document.getElementById('statsVerified'),
  statsCurrentStreak: document.getElementById('statsCurrentStreak'),
  statsBestStreak: document.getElementById('statsBestStreak')
};

let AudioEngineClass = null;
let audioEvents = null;
let audioModes = null;
let audioChordDefinitions = {};
let audioEngine = null;
let visualizer = null;
let booted = false;
const externalSongs = new Map(); // songs registered by stella/*.js (uploads, favourites from the account)
let lastEmittedChordIndex = -2;
let metronomeTimer = null;
let countInTimers = [];
let checkpointExpiryTimer = null;
let successResumeTimer = null;
let toastTimer = null;
let lastUiTick = 0;
let lastAudioFrameUiUpdate = 0;
let discoverQuery = '';
let activeDiscoverCategory = 'all';
let currentSearchTab = 'recently';
let selectedTuningString = null;
let telemetryTimer = null;
let lastChartSnapshot = '';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const pad2 = (value) => String(value).padStart(2, '0');

function readStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (error) {
    console.warn(`STELLA: could not read local preference ${key}.`, error);
    return fallback;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (error) {
    console.warn(`STELLA: could not save ${key}.`, error);
    return false;
  }
}

function loadSavedData() {
  const preferences = readStorage(STORAGE_KEYS.preferences, {});
  state.preferences = { ...DEFAULT_PREFERENCES, ...(preferences && typeof preferences === 'object' ? preferences : {}) };
  state.preferences.reducedMotion = Boolean(state.preferences.reducedMotion);
  state.preferences.soundFeedback = Boolean(state.preferences.soundFeedback);
  state.preferences.micSensitivity = clamp(Number(state.preferences.micSensitivity) || DEFAULT_PREFERENCES.micSensitivity, 0, 100);
  state.preferences.detectionTolerance = Object.hasOwn(TIMING_PRESETS, state.preferences.detectionTolerance) ? state.preferences.detectionTolerance : DEFAULT_PREFERENCES.detectionTolerance;
  state.preferences.defaultMode = state.preferences.defaultMode === 'pro' ? 'pro' : 'beginner';

  const library = readStorage(STORAGE_KEYS.library, {});
  state.library = {
    favorites: Array.isArray(library.favorites) ? library.favorites.filter((id) => typeof id === 'string') : [],
    customSongs: Array.isArray(library.customSongs) ? library.customSongs.filter((song) => song && typeof song.id === 'string' && Array.isArray(song.chords)) : [],
    recentlyPlayed: Array.isArray(library.recentlyPlayed) ? library.recentlyPlayed.filter((id) => typeof id === 'string') : []
  };

  const stats = readStorage(STORAGE_KEYS.stats, {});
  state.mistakes = Math.max(0, Number(stats.mistakes) || 0);
  state.attempts = Math.max(0, Number(stats.attempts) || 0);
  state.correctChords = Math.max(0, Number(stats.correctChords) || 0);
  state.currentStreak = Math.max(0, Number(stats.currentStreak) || 0);
  state.bestStreak = Math.max(state.currentStreak, Number(stats.bestStreak) || 0);
  state.practiceSeconds = Math.max(0, Number(stats.practiceSeconds) || 0);
  state.dailyPractice = stats.dailyPractice && typeof stats.dailyPractice === 'object'
    ? Object.fromEntries(Object.entries(stats.dailyPractice).filter(([day, seconds]) => /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Number(seconds))).map(([day, seconds]) => [day, Math.max(0, Number(seconds))]))
    : {};
  updateAccuracy();
}

function savePreferences() {
  writeStorage(STORAGE_KEYS.preferences, state.preferences);
}

function emit(name, detail = {}) {
  document.dispatchEvent(new CustomEvent(`stella:${name}`, { detail }));
}

function saveLibrary() {
  writeStorage(STORAGE_KEYS.library, state.library);
  emit('library-changed', { library: state.library });
}

function saveStats(force = false) {
  const now = Date.now();
  if (!force && now - state.lastStatsSavedAt < 10000) return;
  state.lastStatsSavedAt = now;
  writeStorage(STORAGE_KEYS.stats, getPracticeStats());
}

function formatTime(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
}

function formatPracticeTime(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return hours > 0 ? `${hours}h ${pad2(minutes)}m` : `${minutes}m`;
}

function updateAccuracy() {
  state.accuracy = state.attempts > 0 ? Math.round((state.correctChords / state.attempts) * 100) : 0;
}

function getPracticeStats() {
  updateAccuracy();
  return {
    mistakes: state.mistakes,
    attempts: state.attempts,
    correctChords: state.correctChords,
    accuracy: state.accuracy,
    currentStreak: state.currentStreak,
    bestStreak: state.bestStreak,
    practiceSeconds: Math.floor(state.practiceSeconds),
    dailyPractice: { ...state.dailyPractice }
  };
}

function updateStatsUI() {
  updateAccuracy();
  if (dom.mistakeCount) dom.mistakeCount.textContent = pad2(state.mistakes);
  if (dom.accuracyValue) {
    dom.accuracyValue.textContent = `${state.accuracy}%`;
  }
  if (dom.accuracyLabel) dom.accuracyLabel.textContent = `${state.correctChords} / ${state.attempts} verified`;
  if (dom.streakCount) dom.streakCount.textContent = pad2(state.currentStreak);
  if (dom.statsPracticeTime) dom.statsPracticeTime.textContent = formatPracticeTime(state.practiceSeconds);
  if (dom.statsAccuracyValue) dom.statsAccuracyValue.textContent = `${state.accuracy}%`;
  if (dom.statsVerified) dom.statsVerified.textContent = state.correctChords.toLocaleString();
  if (dom.statsCurrentStreak) dom.statsCurrentStreak.textContent = String(state.currentStreak);
  if (dom.statsBestStreak) dom.statsBestStreak.textContent = String(state.bestStreak);
  renderPracticeChart();
}

function localDateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function renderPracticeChart() {
  const chart = $('.bars');
  if (!chart) return;
  const today = new Date();
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today);
    date.setDate(today.getDate() - (6 - index));
    return { date, key: localDateKey(date), label: date.toLocaleDateString(undefined, { weekday: 'short' }).toUpperCase() };
  });
  const snapshot = days.map((day) => `${day.key}:${Math.floor((Number(state.dailyPractice[day.key]) || 0) / 60)}`).join('|');
  if (snapshot === lastChartSnapshot) return;
  lastChartSnapshot = snapshot;
  const maxMinutes = Math.max(5, ...days.map((day) => (Number(state.dailyPractice[day.key]) || 0) / 60));
  chart.replaceChildren();
  days.forEach((day, index) => {
    const seconds = Number(state.dailyPractice[day.key]) || 0;
    const bar = document.createElement('i');
    if (index === days.length - 1) bar.classList.add('today');
    bar.style.height = `${seconds > 0 ? Math.max(7, Math.round((seconds / 60 / maxMinutes) * 100)) : 7}%`;
    bar.title = `${day.label}: ${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s`;
    bar.setAttribute('aria-label', bar.title);
    const label = document.createElement('b');
    label.textContent = day.label;
    bar.append(label);
    chart.append(bar);
  });
}

function recordAttempt(correct) {
  state.attempts += 1;
  if (correct) {
    state.correctChords += 1;
    state.currentStreak += 1;
    state.bestStreak = Math.max(state.bestStreak, state.currentStreak);
  } else {
    state.mistakes += 1;
    state.currentStreak = 0;
  }
  updateStatsUI();
  saveStats(true);
  emit('attempt', { chord: state.expectedChord, correct: Boolean(correct) });
}

function getTimingConfig() {
  return TIMING_PRESETS[state.preferences.detectionTolerance] || TIMING_PRESETS.balanced;
}

function showToast(message, type = 'info') {
  let toast = document.getElementById('appToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'appToast';
    toast.className = 'app-toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    document.body.append(toast);
  }
  toast.textContent = message;
  toast.dataset.type = type;
  toast.classList.add('visible');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('visible'), 3200);
}

function setFeedback(chip, title, detail, tone = 'neutral') {
  if (dom.feedbackChip) dom.feedbackChip.textContent = chip;
  if (dom.feedbackStatus) dom.feedbackStatus.textContent = title;
  if (dom.feedbackDetail) dom.feedbackDetail.textContent = detail;
  if (dom.chordFeedback) {
    dom.chordFeedback.classList.remove('is-success', 'is-error', 'is-warning');
    if (tone !== 'neutral') dom.chordFeedback.classList.add(`is-${tone}`);
  }
}

function setPauseMessage(visible, chord = state.expectedChord, detail = '') {
  if (!dom.pauseMessage) return;
  dom.pauseMessage.hidden = !visible || state.mode === 'pro';
  const small = $('small', dom.pauseMessage);
  if (!small) return;
  small.replaceChildren();
  if (detail) {
    small.textContent = detail;
    dom.expectedChord = null;
  } else {
    small.append(document.createTextNode('Play '));
    const expected = document.createElement('b');
    expected.id = 'expectedChord';
    expected.textContent = chord || '—';
    small.append(expected, document.createTextNode(' at the line'));
    dom.expectedChord = expected;
  }
}

function updateMicUI(status, detail = '') {
  if (dom.micStatus) {
    const icon = $('i', dom.micStatus);
    dom.micStatus.textContent = status;
    if (icon) dom.micStatus.prepend(icon);
    dom.micStatus.dataset.state = state.microphoneConnected ? 'connected' : (state.audioStarting ? 'connecting' : 'disconnected');
  }
  const buttonLabel = state.microphoneConnected ? 'Disconnect microphone' : 'Connect microphone';
  if (dom.micButton) {
    dom.micButton.textContent = state.audioStarting ? '…' : (state.microphoneConnected ? '×' : '↗');
    dom.micButton.setAttribute('aria-label', state.audioStarting ? 'Connecting microphone' : buttonLabel);
    dom.micButton.title = state.audioStarting ? 'Connecting microphone' : buttonLabel;
    dom.micButton.disabled = state.audioStarting;
  }
  if (dom.tunerMicButton) {
    dom.tunerMicButton.textContent = state.audioStarting ? 'Connecting…' : (state.microphoneConnected ? 'Disconnect mic' : 'Connect mic');
    dom.tunerMicButton.setAttribute('aria-label', state.audioStarting ? 'Connecting microphone' : buttonLabel);
    dom.tunerMicButton.title = state.audioStarting ? 'Connecting microphone' : buttonLabel;
    dom.tunerMicButton.disabled = state.audioStarting;
  }
  if (dom.tunerConnection) {
    dom.tunerConnection.classList.toggle('connected', state.microphoneConnected);
    const label = dom.tunerConnection.querySelector('span') || dom.tunerConnection;
    if (label) label.textContent = state.microphoneConnected ? 'MIC CONNECTED' : 'MIC NOT CONNECTED';
  }
  if (detail && dom.feedbackDetail) dom.feedbackDetail.textContent = detail;
}

function friendlyAudioError(error) {
  const code = error?.code || 'UNKNOWN';
  const messages = {
    UNSUPPORTED: 'This browser or page context does not support microphone input. Use a current browser on HTTPS or localhost.',
    PERMISSION_DENIED: 'Microphone permission was denied. Allow microphone access in your browser settings, then try again.',
    NO_MICROPHONE: 'No microphone was found. Connect a microphone and try again.',
    DEVICE_IN_USE: 'The microphone is unavailable. Close other apps using it and retry.',
    DEVICE_DISCONNECTED: 'The microphone was disconnected. Reconnect it and tap the microphone button to retry.',
    CONTEXT_SUSPENDED: 'The browser paused audio. Tap the microphone button to reconnect the audio session.',
    CONTEXT_ERROR: 'The browser could not start audio processing. Refresh the page and try again.',
    PROCESSING_ERROR: 'Audio analysis encountered a problem. Reconnect the microphone to retry.',
    UNKNOWN: 'The microphone could not be started. Check the device and browser permissions.'
  };
  return messages[code] || error?.message || messages.UNKNOWN;
}

function showAudioError(error) {
  if (error?.fatal) resetChordDetectionBaseline();
  state.lastAudioError = error || { code: 'UNKNOWN', message: 'Unknown microphone error.' };
  if (state.lastAudioError.code) console.warn(`[STELLA audio] ${state.lastAudioError.code}:`, state.lastAudioError);
  if (state.lastAudioError.fatal) {
    state.microphoneConnected = false;
    state.audioReady = false;
  }
  state.audioStarting = false;
  updateMicUI('Mic unavailable');
  const message = friendlyAudioError(state.lastAudioError);
  setFeedback('MICROPHONE ISSUE', 'Microphone unavailable', message, 'warning');
  if (dom.micStatus) dom.micStatus.title = `${state.lastAudioError.code || 'UNKNOWN'}: ${message}`;
  showToast(message, 'error');
}

function normalizeTimestamp(timestamp) {
  const value = Number(timestamp);
  if (!Number.isFinite(value) || value <= 0) return Date.now();
  // The supplied AudioEngine emits epoch milliseconds. Convert a monotonic
  // performance.now() value if a future engine version uses that clock instead.
  if (value < 1e12 && Number.isFinite(window.performance?.now?.())) return Date.now() - window.performance.now() + value;
  return value;
}

function normalizeChordName(value) {
  const token = String(value || '').trim().replace(/♯/g, '#').replace(/♭/g, 'b');
  if (!token) return '';
  const canonical = Object.keys(audioChordDefinitions).find((name) => name.toLowerCase() === token.toLowerCase());
  return canonical || `${token[0].toUpperCase()}${token.slice(1)}`;
}

function makeVisualizerChord(chordName, duration = 4) {
  const definition = audioChordDefinitions[chordName];
  const voicing = definition?.voicings?.[0];
  if (!Array.isArray(voicing) || voicing.length !== 6) return null;
  return {
    name: chordName,
    duration: Math.max(0.25, Number(duration) || 4),
    notes: voicing.map((fret, string) => ({ string, fret: fret === null ? -1 : Number(fret) }))
  };
}

function getVisualizerChords(song) {
  if (!song || !Array.isArray(song.chords) || !song.chords.length) {
    throw new Error('This song does not contain a chord progression.');
  }
  return song.chords.map((entry) => {
    if (typeof entry === 'string') {
      const name = normalizeChordName(entry);
      const chord = makeVisualizerChord(name, 4);
      if (!chord) throw new Error(`Unsupported chord: ${entry}. Supported chords: ${Object.keys(audioChordDefinitions).join(', ')}.`);
      return chord;
    }
    const name = normalizeChordName(entry?.name || entry?.chord);
    if (!audioChordDefinitions[name]) throw new Error(`Unsupported chord: ${entry?.name || entry?.chord || 'unknown'}. Supported chords: ${Object.keys(audioChordDefinitions).join(', ')}.`);
    if (Array.isArray(entry?.notes) && entry.notes.length === 6) {
      const notes = entry.notes.map((note, index) => ({
        string: Number.isInteger(note?.string) ? note.string : index,
        fret: note?.fret == null ? -1 : Number(note.fret)
      }));
      if (notes.some((note) => note.string < 0 || note.string > 5 || !Number.isFinite(note.fret))) {
        throw new Error(`Invalid fret data for ${name || 'a chord'}.`);
      }
      return { name: name || 'Custom', duration: Math.max(0.25, Number(entry.duration) || 4), notes };
    }
    const chord = makeVisualizerChord(name, entry?.duration || 4);
    if (!chord) throw new Error(`Unsupported chord: ${entry?.name || entry?.chord || 'unknown'}. Supported chords: ${Object.keys(audioChordDefinitions).join(', ')}.`);
    return chord;
  });
}

function updateSongUI(song, chordData) {
  if (dom.songTitle) dom.songTitle.textContent = song.title || 'Untitled practice';
  if (dom.songArtist) dom.songArtist.textContent = song.artist || 'Custom chord sheet';
  if (dom.songTempoMeta) dom.songTempoMeta.textContent = `${state.bpm} BPM`;
  if (dom.songTuningMeta) dom.songTuningMeta.textContent = `${song.tuning || 'Standard'} TUNING`;
  if (dom.songLengthMeta) dom.songLengthMeta.textContent = formatTime(chordData.reduce((sum, chord) => sum + chord.duration, 0) * 60 / state.bpm);
  const cover = $('.cover');
  if (cover) {
    const initial = $('span', cover);
    if (initial) initial.textContent = (song.title || 'G').slice(0, 2).toUpperCase();
    const count = $('b', cover);
    if (count) count.innerHTML = `01<span>/</span>${pad2(chordData.length)}`;
  }
}

function clearCheckpointState() {
  window.clearTimeout(checkpointExpiryTimer);
  window.clearTimeout(successResumeTimer);
  state.isWaitingForChord = false;
  state.checkpointToken = null;
  state.checkpointTimestamp = null;
  state.checkpointExpired = false;
  state.lastDetectionTimestamp = null;
  state.lastDetectionChord = null;
  setPauseMessage(false);
}

function resetChordDetectionBaseline() {
  state.lastDetectionChord = null;
  state.lastDetectionTimestamp = null;
}

function syncPositionFromVisualizer() {
  const visualState = visualizer?.getState?.();
  if (!visualState) return;
  state.currentChordIndex = visualState.currentIndex;
  state.currentChord = visualState.currentChord;
  state.nextChord = visualState.nextChord;
  state.isPlaying = Boolean(visualState.isPlaying);
  state.bpm = Number(visualState.bpm) || state.bpm;
  if (!state.isWaitingForChord && state.mode === 'beginner') {
    state.expectedChord = visualState.currentChord;
  }
  updateTransportUI();
  if (visualState.currentIndex !== lastEmittedChordIndex) {
    lastEmittedChordIndex = visualState.currentIndex;
    emit('chord', { index: visualState.currentIndex, chord: visualState.currentChord, next: visualState.nextChord });
  }
}

function updateTransportUI() {
  if (dom.playButton) {
    dom.playButton.textContent = state.isPlaying ? 'Ⅱ' : '▶';
    dom.playButton.setAttribute('aria-label', state.isPlaying ? 'Pause practice' : 'Play practice');
    dom.playButton.setAttribute('aria-pressed', String(state.isPlaying));
  }
  if (dom.bpmSlider && Number(dom.bpmSlider.value) !== state.bpm) dom.bpmSlider.value = String(state.bpm);
  if (dom.bpmDisplay) {
    const unit = $('small', dom.bpmDisplay);
    const numberNode = dom.bpmDisplay.firstChild;
    if (unit) {
      if (numberNode && numberNode.nodeType === 3) numberNode.textContent = `${state.bpm} `;
      else dom.bpmDisplay.insertBefore(document.createTextNode(`${state.bpm} `), unit);
      unit.textContent = 'BPM';
    } else dom.bpmDisplay.textContent = `${state.bpm} BPM`;
  }
  if (dom.speedSelector) dom.speedSelector.textContent = `${state.playbackSpeed.toFixed(2).replace(/0$/, '')}×`;
  if (dom.metronomeToggle) {
    dom.metronomeToggle.classList.toggle('active', state.metronomeEnabled);
    dom.metronomeToggle.setAttribute('aria-pressed', String(state.metronomeEnabled));
  }
  if (dom.countInToggle) {
    dom.countInToggle.classList.toggle('active', state.countInEnabled);
    dom.countInToggle.setAttribute('aria-pressed', String(state.countInEnabled));
  }
  if (dom.speedSelector) dom.speedSelector.setAttribute('aria-label', `Playback speed ${state.playbackSpeed} times; click to change`);
}

function updateTelemetry() {
  if (!visualizer?.getState) return;
  const visualState = visualizer.getState();
  state.isPlaying = Boolean(visualState.isPlaying);
  state.currentChordIndex = visualState.currentIndex;
  state.currentChord = visualState.currentChord;
  state.nextChord = visualState.nextChord;
  const bpm = Number(visualState.bpm) || state.bpm;
  const totalBeats = Math.max(1, Number(visualState.songDuration) || 1);
  const elapsedSeconds = Math.max(0, Number(visualState.elapsedTime) || 0);
  const totalSeconds = totalBeats * 60 / bpm;
  const beatInLoop = ((Number(visualState.currentBeat) || 0) % totalBeats + totalBeats) % totalBeats;
  const percent = clamp(Math.round((beatInLoop / totalBeats) * 100), 0, 100);

  if (dom.playedTime) dom.playedTime.textContent = formatTime(beatInLoop * 60 / bpm);
  if (dom.totalTime) dom.totalTime.textContent = formatTime(totalSeconds);
  if (dom.telemetryProgress) dom.telemetryProgress.style.width = `${percent}%`;
  if (dom.telemetryPercent) dom.telemetryPercent.textContent = `${percent}%`;
  if (dom.songLengthMeta && state.currentSong) dom.songLengthMeta.textContent = formatTime(totalSeconds);
  if (dom.songTempoMeta) dom.songTempoMeta.textContent = `${bpm} BPM`;

  const uiNow = window.performance.now();
  const practiceDelta = lastUiTick ? clamp((uiNow - lastUiTick) / 1000, 0, 1) : 0;
  if (state.isPlaying && practiceDelta > 0) {
    state.practiceSeconds += practiceDelta;
    const todayKey = localDateKey(new Date());
    state.dailyPractice[todayKey] = (Number(state.dailyPractice[todayKey]) || 0) + practiceDelta;
    const retainedDays = Object.keys(state.dailyPractice).sort().slice(-45);
    state.dailyPractice = Object.fromEntries(retainedDays.map((key) => [key, state.dailyPractice[key]]));
  }
  lastUiTick = uiNow;
  updateTransportUI();
  updateStatsUI();
  saveStats(false);
}

function stopMetronome() {
  if (metronomeTimer !== null) window.clearInterval(metronomeTimer);
  metronomeTimer = null;
}

function startMetronome() {
  stopMetronome();
  if (!state.metronomeEnabled || !state.isPlaying || state.countInActive) return;
  const interval = 60000 / (state.bpm * state.playbackSpeed);
  soundFeedback.playClick(true, 0.035);
  let beat = 1;
  metronomeTimer = window.setInterval(() => {
    if (!state.isPlaying || !state.metronomeEnabled) return stopMetronome();
    soundFeedback.playClick(beat % 4 === 0, 0.035);
    beat += 1;
  }, interval);
}

const soundFeedback = (() => {
  let context = null;
  let masterGain = null;

  function ensureContext() {
    if (!context) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return null;
      context = new AudioContextClass({ latencyHint: 'interactive' });
      masterGain = context.createGain();
      masterGain.gain.value = 0.65;
      masterGain.connect(context.destination);
    }
    if (context.state === 'suspended') context.resume().catch(() => {});
    return context;
  }

  function tone(frequency, duration, type = 'sine', peak = 0.18, force = false) {
    if (!state.preferences.soundFeedback && !force) return;
    const ctx = ensureContext();
    if (!ctx || !masterGain) return;
    try {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      const now = ctx.currentTime;
      oscillator.type = type;
      oscillator.frequency.setValueAtTime(frequency, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * state.volume), now + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + Math.max(0.025, duration));
      oscillator.connect(gain);
      gain.connect(masterGain);
      oscillator.start(now);
      oscillator.stop(now + duration + 0.02);
      oscillator.onended = () => { try { oscillator.disconnect(); gain.disconnect(); } catch (_) { /* already released */ } };
    } catch (error) {
      console.debug('STELLA: optional sound feedback unavailable.', error);
    }
  }

  return {
    prepare: ensureContext,
    playClick(accent = false, duration = 0.045) {
      if (!state.metronomeEnabled && accent !== 'count-in') return;
      tone(accent === true ? 1250 : accent === 'count-in' ? 920 : 820, duration, 'sine', accent ? 0.16 : 0.1, true);
    },
    playCorrect() { tone(880, 0.12, 'sine', 0.2); window.setTimeout(() => tone(1175, 0.15, 'sine', 0.14), 85); },
    playIncorrect() { tone(185, 0.16, 'triangle', 0.12); },
    playCheckpoint() { tone(620, 0.055, 'sine', 0.08); }
  };
})();

function cancelCountIn() {
  countInTimers.forEach((timer) => window.clearTimeout(timer));
  countInTimers = [];
  state.countInActive = false;
}

function startCountIn() {
  cancelCountIn();
  if (!state.countInEnabled) return false;
  state.countInActive = true;
  setFeedback('COUNT-IN', 'Get ready', 'Four beats, then the practice lane starts.');
  const interval = 60000 / (state.bpm * state.playbackSpeed);
  for (let index = 0; index <= 4; index += 1) {
    const timer = window.setTimeout(() => {
      if (!state.countInActive) return;
      if (index < 4) soundFeedback.playClick('count-in', 0.055);
      else {
        state.countInActive = false;
        countInTimers = [];
        visualizer?.play?.();
        syncPositionFromVisualizer();
        startMetronome();
      }
    }, Math.round(interval * index));
    countInTimers.push(timer);
  }
  return true;
}

function playFromUserAction() {
  if (!visualizer || !state.visualizerReady || state.tunerActive) {
    showToast('Open the practice cockpit before starting playback.', 'warning');
    return;
  }
  if (state.countInActive) {
    cancelCountIn();
    setFeedback('COUNT-IN CANCELLED', 'Practice not started', 'Press play again when you are ready.');
    return;
  }
  if (state.isWaitingForChord && state.mode === 'beginner') {
    showToast(`Play ${state.expectedChord} to clear this checkpoint, or use the next/previous chord controls.`, 'warning');
    return;
  }
  if (state.isPlaying) {
    clearCheckpointState();
    cancelCountIn();
    visualizer.pause();
    stopMetronome();
    syncPositionFromVisualizer();
    setFeedback('PAUSED', 'Practice paused', 'Press play when you are ready to continue.');
    return;
  }
  soundFeedback.prepare();
  if (state.countInEnabled) {
    startCountIn();
  } else {
    visualizer.play();
    syncPositionFromVisualizer();
    startMetronome();
  }
}

function pauseForCheckpoint(payload) {
  if (state.mode !== 'beginner' || state.tunerActive) return;
  const chord = payload?.chord;
  if (!chord || !chord.name) return;
  const token = payload.token || `${payload.index}:${payload.beat}`;
  if (token === state.checkpointToken) return;

  window.clearTimeout(checkpointExpiryTimer);
  window.clearTimeout(successResumeTimer);
  state.checkpointToken = token;
  state.checkpointTimestamp = normalizeTimestamp(payload.checkpointTime || Date.now());
  state.checkpointExpired = false;
  state.currentChordIndex = Number(payload.index);
  state.currentChord = chord.name;
  state.expectedChord = normalizeChordName(chord.name);
  state.expectedVoicing = Array.isArray(chord.notes) ? chord.notes.map((note) => note.fret) : null;
  state.isWaitingForChord = true;
  state.lastTimingClassification = 'NO_INPUT';
  visualizer?.pause?.();
  stopMetronome();
  syncPositionFromVisualizer();

  const micMessage = state.microphoneConnected
    ? `Listening for ${state.expectedChord}. Strum once, cleanly.`
    : `Connect your microphone to verify ${state.expectedChord}.`;
  setFeedback('WAITING FOR CHORD', state.microphoneConnected ? `Listening for ${state.expectedChord}` : `Connect mic for ${state.expectedChord}`, micMessage);
  setPauseMessage(true, state.expectedChord, state.microphoneConnected ? `Play ${state.expectedChord} at the line` : `Connect the mic, then play ${state.expectedChord}`);
  soundFeedback.playCheckpoint();

  const { lateMs } = getTimingConfig();
  checkpointExpiryTimer = window.setTimeout(() => {
    if (!state.isWaitingForChord || state.checkpointToken !== token) return;
    state.checkpointExpired = true;
    setFeedback('TOO LATE', `Still waiting for ${state.expectedChord}`, 'The checkpoint has passed. Play the chord again on the line to continue. ', 'warning');
    setPauseMessage(true, state.expectedChord, `Too late — try ${state.expectedChord} again`);
  }, lateMs);
}

function classifyTiming(deltaMs) {
  const { perfectMs, acceptableMs } = getTimingConfig();
  if (deltaMs < -acceptableMs) return 'EARLY';
  if (deltaMs > acceptableMs) return 'LATE';
  return Math.abs(deltaMs) <= perfectMs ? 'PERFECT' : 'GOOD';
}

function onChordDetected(result) {
  if (!result || state.audioMode !== audioModes?.CHORD || state.tunerActive || $('.section.active')?.dataset.panel !== 'studio') return;
  const detectedChord = normalizeChordName(result.chord);
  if (!detectedChord) return;

  const confidence = Number(result.confidence);
  const score = Number(result.score);
  if ((Number.isFinite(confidence) && confidence < 0.35) || (Number.isFinite(score) && score < 0.78)) {
    if (state.isWaitingForChord) setFeedback('UNCLEAR CHORD', `Could not verify ${detectedChord}`, `Strum ${state.expectedChord} clearly, with all strings ringing.`, 'warning');
    return;
  }

  // CHORD_DETECTED repeats the stable chord roughly 10 times/second. Only a
  // `changed` event starts a new verification attempt. That also prevents a
  // chord held before PLAY HERE from being accepted as a fresh strum.
  if (result.changed !== true) return;
  const detectionTimestamp = normalizeTimestamp(result.timestamp);
  if (state.lastDetectionChord === detectedChord) return;
  state.lastDetectionChord = detectedChord;
  state.lastDetectionTimestamp = detectionTimestamp;

  if (state.mode === 'pro') {
    setFeedback('FLOW STATE', `Detected ${detectedChord}`, 'Chord recognition is running; the timeline keeps moving.', 'neutral');
    return;
  }
  if (!state.isWaitingForChord || !state.checkpointToken) return;
  const deltaMs = detectionTimestamp - state.checkpointTimestamp;
  const timing = classifyTiming(deltaMs);

  if (timing === 'EARLY') {
    state.lastTimingClassification = 'EARLY';
    setFeedback('WAIT FOR THE LINE', `Heard ${detectedChord} a little early`, `Wait for the block to meet PLAY HERE, then strum ${state.expectedChord}.`, 'warning');
    return;
  }

  if (timing === 'LATE') {
    state.lastTimingClassification = 'LATE';
    recordAttempt(false);
    setFeedback('TOO LATE', `${detectedChord} arrived late`, `Expected ${state.expectedChord}. Try again right on the PLAY HERE line.`, 'warning');
    setPauseMessage(true, state.expectedChord, `Late — play ${state.expectedChord} on the line`);
    soundFeedback.playIncorrect();
    return;
  }

  if (detectedChord !== state.expectedChord) {
    state.lastTimingClassification = 'WRONG_CHORD';
    recordAttempt(false);
    setFeedback('WRONG CHORD', `Heard ${detectedChord} · expected ${state.expectedChord}`, 'Let the strings settle, then try the expected shape again.', 'error');
    setPauseMessage(true, state.expectedChord, `Expected ${state.expectedChord} — try again`);
    soundFeedback.playIncorrect();
    return;
  }

  state.lastTimingClassification = timing;
  recordAttempt(true);
  const completedToken = state.checkpointToken;
  state.isWaitingForChord = false;
  state.checkpointExpired = false;
  window.clearTimeout(checkpointExpiryTimer);
  setPauseMessage(false);
  const timingLabel = timing === 'PERFECT' ? 'Perfect timing' : 'Good timing';
  setFeedback('✓ CHORD VERIFIED', `Clean ${state.expectedChord}`, `${timingLabel}. Moving to the next chord.`, 'success');
  if (dom.chordFeedback) {
    dom.chordFeedback.classList.remove('is-success');
    void dom.chordFeedback.offsetWidth;
    dom.chordFeedback.classList.add('is-success');
  }
  soundFeedback.playCorrect();
  successResumeTimer = window.setTimeout(() => {
    if (state.mode !== 'beginner' || state.tunerActive || state.isWaitingForChord || state.checkpointToken !== completedToken) return;
    state.checkpointToken = null;
    visualizer?.play?.();
    syncPositionFromVisualizer();
    startMetronome();
  }, 360);
}

function onAudioReady(info) {
  resetChordDetectionBaseline();
  state.microphoneConnected = true;
  state.audioReady = true;
  state.audioStarting = false;
  state.lastAudioError = null;
  updateMicUI('Mic connected');
  const label = info?.deviceLabel ? `Connected: ${info.deviceLabel}` : 'Microphone connected';
  if (state.isWaitingForChord) {
    setFeedback('WAITING FOR CHORD', `Listening for ${state.expectedChord}`, `Strum ${state.expectedChord} when you are ready.`);
  } else {
    setFeedback('MICROPHONE READY', 'Microphone connected', label);
  }
  showToast(label, 'success');
}

function onAudioStopped(payload) {
  resetChordDetectionBaseline();
  state.microphoneConnected = false;
  state.audioReady = false;
  state.audioStarting = false;
  updateMicUI('Mic disconnected');
  if (state.isWaitingForChord) {
    setFeedback('MICROPHONE OFF', `Waiting for ${state.expectedChord}`, 'Reconnect the microphone to verify this checkpoint.', 'warning');
    setPauseMessage(true, state.expectedChord, `Connect mic to continue with ${state.expectedChord}`);
  } else if (!state.lastAudioError) {
    setFeedback('MICROPHONE OFF', 'Microphone disconnected', 'Your practice position and progress are saved.');
  }
  if (payload?.reason === 'ERROR' && state.lastAudioError) updateMicUI('Mic unavailable');
}

function onNoInput(info) {
  state.lastTimingClassification = 'NO_INPUT';
  state.lastDetectionChord = null;
  state.lastDetectionTimestamp = null;
  if (state.audioMode === audioModes?.TUNER || state.tunerActive) {
    state.tunerNote = null;
    if (dom.tunerStatus) dom.tunerStatus.textContent = info?.reason === 'SILENCE' ? 'Waiting for a string to ring…' : 'Play one string clearly…';
    if (dom.tunerNote) dom.tunerNote.textContent = '—';
    if (dom.tunerFrequency) { dom.tunerFrequency.textContent = '— '; const unit = document.createElement('small'); unit.textContent = 'HZ'; dom.tunerFrequency.append(unit); }
    if (dom.tunerNeedle) dom.tunerNeedle.style.transform = 'rotate(0deg)';
    return;
  }
  if (state.isWaitingForChord) {
    setFeedback('WAITING FOR CHORD', state.microphoneConnected ? `Listening for ${state.expectedChord}` : `Connect mic for ${state.expectedChord}`, state.microphoneConnected ? 'Strum the expected chord when the block reaches the line.' : 'Connect the microphone to verify this chord.');
  }
}

function updateTunerNote(note) {
  if (!note) return;
  state.tunerNote = note.noteName || `${note.note || '—'}${note.octave ?? ''}`;
  if (dom.tunerNote) {
    dom.tunerNote.textContent = note.note || '—';
    const octave = document.createElement('small');
    octave.textContent = String(note.octave ?? '');
    dom.tunerNote.append(octave);
  }
  if (dom.tunerFrequency) {
    dom.tunerFrequency.textContent = `${Number(note.frequency || 0).toFixed(1)} `;
    const unit = document.createElement('small');
    unit.textContent = 'HZ';
    dom.tunerFrequency.append(unit);
  }
  if (dom.tunerNeedle) {
    const cents = clamp(Number(note.cents) || 0, -50, 50);
    dom.tunerNeedle.style.transform = `rotate(${clamp(cents * 0.85, -42, 42)}deg)`;
  }
  if (dom.tunerStatus) {
    const cents = Number(note.cents) || 0;
    const sign = cents > 0 ? '+' : '';
    const confidence = `${Math.round((note.confidence || 0) * 100)}% confidence`;
    const targetMismatch = selectedTuningString !== null && note.string?.number !== selectedTuningString;
    const selected = selectedTuningString !== null ? audioEngine?.getTuning?.()?.strings?.find((item) => item.number === selectedTuningString) : null;
    const targetText = targetMismatch && selected ? `Target ${selected.name} · ` : '';
    dom.tunerStatus.textContent = `${targetText}${state.tunerNote} · ${sign}${cents.toFixed(1)} cents · ${confidence}`;
  }
}

function onTuningStatus(status) {
  const tuningStatus = String(status?.status || 'WAITING').toUpperCase();
  if (dom.tunerStatus) {
    const cents = Number(status?.cents) || 0;
    const stringName = status?.string?.name ? ` · ${status.string.name} string` : '';
    dom.tunerStatus.textContent = `${tuningStatus.replace('_', ' ')}${stringName} · ${cents > 0 ? '+' : ''}${cents.toFixed(1)} cents`;
  }
  const consoleElement = $('.tuner-console');
  if (consoleElement) {
    consoleElement.classList.remove('is-flat', 'is-sharp', 'is-in-tune');
    consoleElement.classList.add(`is-${tuningStatus.toLowerCase().replace('_', '-')}`);
  }
  const labels = $('.needle-labels');
  if (labels) {
    $$('span, strong', labels).forEach((element) => element.classList.remove('selected'));
    const target = tuningStatus === 'FLAT' ? $('span:first-child', labels)
      : tuningStatus === 'SHARP' ? $('span:last-child', labels) : $('strong', labels);
    target?.classList.add('selected');
  }
  if (dom.tunerNeedle && Number.isFinite(Number(status?.cents))) {
    dom.tunerNeedle.style.transform = `rotate(${clamp(Number(status.cents) * 0.85, -42, 42)}deg)`;
  }
}

function onAudioFrame(frame) {
  const now = Date.now();
  if (!frame || now - lastAudioFrameUiUpdate < 180) return;
  lastAudioFrameUiUpdate = now;
  const meter = document.getElementById('micLevel');
  if (meter && Number.isFinite(Number(frame.rms))) {
    meter.style.width = `${clamp(Number(frame.rms) * 1600, 0, 100)}%`;
  }
}

function connectAudioEvents() {
  if (!audioEngine || !audioEvents) return;
  audioEngine.on(audioEvents.AUDIO_READY, onAudioReady);
  audioEngine.on(audioEvents.AUDIO_STOPPED, onAudioStopped);
  audioEngine.on(audioEvents.CHORD_DETECTED, onChordDetected);
  audioEngine.on(audioEvents.NOTE_DETECTED, updateTunerNote);
  audioEngine.on(audioEvents.TUNING_STATUS, onTuningStatus);
  audioEngine.on(audioEvents.NO_INPUT, onNoInput);
  audioEngine.on(audioEvents.AUDIO_FRAME, onAudioFrame);
  audioEngine.on(audioEvents.AUDIO_ERROR, showAudioError);
}

async function connectMicrophone() {
  if (!audioEngine || !AudioEngineClass) {
    showAudioError({ code: 'UNSUPPORTED', message: 'The audio engine could not be loaded.', fatal: true });
    return false;
  }
  if (state.audioStarting) return false;
  const status = audioEngine.getStatus?.();
  if (state.microphoneConnected && status?.isListening && status.contextState === 'running') {
    await audioEngine.stop();
    return false;
  }

  state.audioStarting = true;
  state.lastAudioError = null;
  updateMicUI('Connecting microphone');
  setFeedback('CONNECTING', 'Requesting microphone access', 'Your browser will ask for permission.');
  soundFeedback.prepare();

  const initResult = await audioEngine.init();
  if (!initResult?.supported) {
    state.audioStarting = false;
    showAudioError(initResult?.error || { code: 'UNSUPPORTED', fatal: true });
    return false;
  }

  // If a previous session was left suspended, stop it and create a fresh stream
  // from this explicit user gesture; AudioEngine remains the same single instance.
  const currentStatus = audioEngine.getStatus?.();
  if (currentStatus?.isListening && currentStatus.contextState !== 'running') {
    await audioEngine.stop();
  }

  const started = await audioEngine.start();
  state.audioStarting = false;
  if (!started) {
    const engineStatus = audioEngine.getStatus?.();
    if (!state.lastAudioError) showAudioError(engineStatus?.lastError || { code: 'UNKNOWN', fatal: true });
    return false;
  }
  // AUDIO_READY normally arrives before start() resolves. This guard also keeps
  // the button state correct if a compatible engine implementation omits it.
  const finalStatus = audioEngine.getStatus?.();
  if (finalStatus?.isListening) {
    state.microphoneConnected = true;
    state.audioReady = true;
    updateMicUI('Mic connected');
  }
  if (state.isWaitingForChord) {
    setFeedback('WAITING FOR CHORD', `Listening for ${state.expectedChord}`, `Strum ${state.expectedChord} when you are ready.`);
  }
  return true;
}

function setPracticeMode(mode) {
  if (mode !== 'beginner' && mode !== 'pro') return;
  const previousMode = state.mode;
  if (mode === previousMode) return;
  const wasWaitingAtCheckpoint = state.isWaitingForChord;
  const successWasPending = successResumeTimer !== null;
  state.mode = mode;
  if (audioEngine && audioModes) {
    const changedAudioMode = state.audioMode !== audioModes.CHORD;
    try { audioEngine.setMode(audioModes.CHORD); } catch (error) { console.warn('Could not switch audio engine to chord mode.', error); }
    state.audioMode = audioModes.CHORD;
    if (changedAudioMode) resetChordDetectionBaseline();
  }
  clearCheckpointState();
  if (dom.beginnerMode) {
    dom.beginnerMode.classList.toggle('active', mode === 'beginner');
    dom.beginnerMode.setAttribute('aria-pressed', String(mode === 'beginner'));
  }
  if (dom.proMode) {
    dom.proMode.classList.toggle('active', mode === 'pro');
    dom.proMode.setAttribute('aria-pressed', String(mode === 'pro'));
  }
  setPauseMessage(false);

  if (mode === 'pro') {
    cancelCountIn();
    if ((wasWaitingAtCheckpoint || successWasPending) && !state.tunerActive && visualizer && !visualizer.getState()?.isPlaying) visualizer.play();
    syncPositionFromVisualizer();
    startMetronome();
    setFeedback('CONTINUOUS PLAY', 'Flow state enabled', 'The lane will keep moving without chord verification.');
  } else {
    setFeedback('WAIT-FOR-NOTE', 'Checkpoint practice enabled', state.microphoneConnected ? 'The lane will pause at each chord.' : 'Connect your microphone to verify each chord.');
    if (previousMode === 'pro' && state.isPlaying) startMetronome();
  }
}

function clearPlaybackTimers() {
  cancelCountIn();
  stopMetronome();
  window.clearTimeout(checkpointExpiryTimer);
  window.clearTimeout(successResumeTimer);
}

function showPanel(name) {
  const validPanel = dom.panels.some((panel) => panel.dataset.panel === name);
  if (!validPanel) return;
  const wasTuner = state.tunerActive;
  dom.panels.forEach((panel) => panel.classList.toggle('active', panel.dataset.panel === name));
  dom.navItems.forEach((item) => {
    const active = item.dataset.section === name;
    item.classList.toggle('active', active);
    item.setAttribute('aria-current', active ? 'page' : 'false');
  });
  const activeNav = dom.navItems.find((item) => item.dataset.section === name && $('.nav-label', item));
  const activePanel = dom.panels.find((panel) => panel.dataset.panel === name);
  const titleText = (activeNav && $('.nav-label', activeNav)?.textContent) || activePanel?.dataset.title || name;
  if (dom.pageTitle) dom.pageTitle.textContent = titleText.trim().toUpperCase();
  dom.sidebar?.classList.remove('open');
  if (dom.menuToggle) dom.menuToggle.setAttribute('aria-expanded', 'false');

  state.tunerActive = name === 'tuner';
  if (name !== 'studio') {
    const wasWaitingAtCheckpoint = state.isWaitingForChord;
    const waitingIndex = state.currentChordIndex;
    clearPlaybackTimers();
    if (wasWaitingAtCheckpoint && Number.isInteger(waitingIndex) && waitingIndex >= 0) {
      clearCheckpointState();
      visualizer?.seekToChord?.(waitingIndex);
      setFeedback('CHECKPOINT SAVED', `Ready to retry ${state.currentChord || 'this chord'}`, 'Your place is preserved. Press play when you return to the practice cockpit.');
    }
    visualizer?.pause?.();
    state.isPlaying = false;
    syncPositionFromVisualizer();
  }
  if (state.tunerActive) {
    clearPlaybackTimers();
    visualizer?.pause?.();
    state.isPlaying = false;
    if (audioEngine && audioModes) {
      try { audioEngine.setMode(audioModes.TUNER); state.audioMode = audioModes.TUNER; resetChordDetectionBaseline(); } catch (error) { console.warn('Could not switch to tuner mode.', error); }
    }
    if (dom.tunerStatus) dom.tunerStatus.textContent = state.microphoneConnected ? 'Play one string to begin tuning.' : 'Connect the microphone to start tuning.';
    if (!state.microphoneConnected) setFeedback('TUNER READY', 'Connect microphone', 'The tuner works with a single clearly played string.');
  } else if (wasTuner && audioEngine && audioModes) {
    try { audioEngine.setMode(audioModes.CHORD); state.audioMode = audioModes.CHORD; resetChordDetectionBaseline(); } catch (error) { console.warn('Could not restore chord mode.', error); }
  }
  updateTransportUI();
  emit('panel', { name });
}

function createArt(song, index = 0) {
  const art = document.createElement('div');
  const palette = ['art-clay', 'art-sage', 'art-sand', 'art-ink'];
  art.className = `art ${palette[index % palette.length]}`;
  const initial = document.createElement('span');
  initial.textContent = (song.title || 'G').slice(0, 1).toUpperCase();
  art.append(initial);
  return art;
}

function isFavorite(songId) {
  return state.library.favorites.includes(songId);
}

function makeSongCard(song, index) {
  const card = document.createElement('article');
  card.className = 'discover-card';
  card.dataset.songId = song.id;
  card.append(createArt(song, index));

  const copy = document.createElement('div');
  const meta = document.createElement('span');
  meta.className = 'mini-label';
  meta.textContent = `${song.category || 'CUSTOM'} / ${song.bpm || 92} BPM`;
  const title = document.createElement('h3');
  title.textContent = song.title;
  const artist = document.createElement('p');
  artist.textContent = song.artist || 'Custom chord sheet';
  const description = document.createElement('p');
  description.className = 'song-description';
  description.textContent = song.description || `${song.chords.length} chord practice loop`;
  const start = document.createElement('button');
  start.type = 'button';
  start.className = 'text-btn';
  start.dataset.action = 'start-song';
  start.dataset.songId = song.id;
  start.textContent = 'Start learning →';
  copy.append(meta, title, artist, description, start);

  const favorite = document.createElement('button');
  favorite.type = 'button';
  favorite.className = 'add-btn';
  favorite.dataset.action = 'favorite-song';
  favorite.dataset.songId = song.id;
  favorite.textContent = isFavorite(song.id) ? '✓' : '＋';
  favorite.setAttribute('aria-label', isFavorite(song.id) ? `Remove ${song.title} from favorites` : `Add ${song.title} to favorites`);
  favorite.setAttribute('aria-pressed', String(isFavorite(song.id)));
  card.append(copy, favorite);
  return card;
}

function chordNamesText(song) {
  return (song?.chords || []).map((chord) => typeof chord === 'string' ? chord : (chord?.name || chord?.chord || '')).filter(Boolean).join(' ');
}

function allSongs() {
  const samples = SAMPLE_SONGS.map((song) => ({ ...song, chords: [...song.chords] }));
  const custom = state.library.customSongs.map((song) => ({ ...song, chords: [...song.chords], category: 'Custom' }));
  const seen = new Set([...samples, ...custom].map((song) => song.id));
  const registered = [...externalSongs.values()].filter((song) => !seen.has(song.id) && Array.isArray(song.chords) && song.chords.length);
  return [...samples, ...custom, ...registered];
}

function renderDiscover(query = discoverQuery) {
  if (!dom.searchResults) return;
  discoverQuery = query.trim().toLowerCase();
  const songs = allSongs().filter((song) => {
    const text = `${song.title} ${song.artist || ''} ${chordNamesText(song)} ${song.category || ''} ${song.style || ''}`.toLowerCase();
    const matchesQuery = !discoverQuery || text.includes(discoverQuery);
    const matchesFilter = activeDiscoverCategory === 'all'
      || String(song.category || '').toLowerCase() === activeDiscoverCategory
      || String(song.style || '').toLowerCase() === activeDiscoverCategory;
    return matchesQuery && matchesFilter;
  });
  dom.searchResults.replaceChildren();
  if (!songs.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'No matching practice loops. Try a title, artist, or chord name.';
    dom.searchResults.append(empty);
    return;
  }
  songs.forEach((song, index) => dom.searchResults.append(makeSongCard(song, index)));
}

function findSong(songId) {
  return allSongs().find((song) => song.id === songId) || externalSongs.get(songId) || null;
}

function rememberPlayedSong(song) {
  state.library.recentlyPlayed = [song.id, ...state.library.recentlyPlayed.filter((id) => id !== song.id)].slice(0, 12);
  saveLibrary();
  renderLibrary();
}

function loadSong(song, options = {}) {
  if (!song || !visualizer?.setSong) {
    showToast('The practice visualizer is not ready yet.', 'error');
    return false;
  }
  let visualChords;
  try {
    visualChords = getVisualizerChords(song);
  } catch (error) {
    showToast(error.message, 'error');
    return false;
  }
  clearPlaybackTimers();
  clearCheckpointState();
  const accepted = visualizer.setSong(visualChords);
  if (!accepted) {
    showToast('This chord progression could not be loaded.', 'error');
    return false;
  }

  state.currentSong = {
    id: song.id || `custom-${Date.now()}`,
    title: String(song.title || 'Untitled practice').trim(),
    artist: String(song.artist || 'Custom chord sheet').trim(),
    bpm: clamp(Math.round(Number(song.bpm) || 92), 50, 180),
    tuning: song.tuning || 'Standard',
    category: song.category || 'Custom',
    style: song.style || 'Strumming',
    chords: song.chords.map((chord) => typeof chord === 'string' ? chord : { name: chord.name || chord.chord, duration: Number(chord.duration) || 4 }),
    kind: song.kind || null,
    description: song.description || '',
    sections: song.sections || null,
    source: song.source || null,
    notes: song.notes || ''
  };
  lastEmittedChordIndex = -2;
  state.bpm = state.currentSong.bpm;
  visualizer.setBPM(state.bpm);
  if (typeof visualizer.setSpeed === 'function') visualizer.setSpeed(state.playbackSpeed);
  if (dom.bpmSlider) dom.bpmSlider.value = String(state.bpm);
  state.expectedChord = visualChords[0]?.name || null;
  state.expectedVoicing = visualChords[0]?.notes.map((note) => note.fret) || null;
  state.currentChordIndex = 0;
  state.currentChord = visualChords[0]?.name || null;
  state.nextChord = visualChords[1]?.name || visualChords[0]?.name || null;
  state.isPlaying = false;
  updateSongUI(state.currentSong, visualChords);
  syncPositionFromVisualizer();
  updateTelemetry();
  setFeedback('READY TO PRACTICE', `Loaded ${state.currentSong.title}`, 'Press play to bring the first chord to PLAY HERE.');
  setPauseMessage(false);
  updateTransportUI();
  if (options.remember !== false) rememberPlayedSong(state.currentSong);
  if (options.openStudio !== false) showPanel('studio');
  if (options.toast !== false) showToast(`${state.currentSong.title} loaded`, 'success');
  if (options.emit !== false) emit('song-loaded', { song: state.currentSong, resumed: Boolean(options.resumed) });
  return true;
}

function toggleFavorite(songId) {
  const song = findSong(songId);
  if (!song) return;
  if (isFavorite(songId)) {
    state.library.favorites = state.library.favorites.filter((id) => id !== songId);
    showToast(`Removed ${song.title} from favorites.`);
  } else {
    state.library.favorites = [...state.library.favorites, songId];
    showToast(`Added ${song.title} to favorites.`, 'success');
  }
  saveLibrary();
  renderDiscover();
  renderLibrary();
  emit('favorite-toggled', { song, favorite: isFavorite(songId) });
}

function renderLibrary() {
  if (!dom.library) return;
  const tabs = $$('.library-tabs button');
  tabs.forEach((button, index) => {
    const tab = ['recently', 'favorites', 'custom'][index] || 'recently';
    button.classList.toggle('active', state.activeLibraryTab === tab);
    button.setAttribute('aria-pressed', String(state.activeLibraryTab === tab));
    button.dataset.libraryTab = tab;
  });

  let songs = [];
  if (state.activeLibraryTab === 'favorites') {
    songs = state.library.favorites.map((id) => findSong(id)).filter(Boolean);
  } else if (state.activeLibraryTab === 'custom') {
    songs = state.library.customSongs.map((song) => ({ ...song, category: 'Custom' }));
  } else {
    songs = state.library.recentlyPlayed.map((id) => findSong(id)).filter(Boolean);
  }
  const query = String(dom.librarySearch?.value || '').trim().toLowerCase();
  if (query) songs = songs.filter((song) => `${song.title} ${song.artist || ''} ${chordNamesText(song)}`.toLowerCase().includes(query));

  dom.library.replaceChildren();
  const head = document.createElement('div');
  head.className = 'table-head';
  ['SONG', 'CHORDS', 'TEMPO', ''].forEach((label) => {
    const span = document.createElement('span');
    span.textContent = label;
    head.append(span);
  });
  dom.library.append(head);

  if (!songs.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = query
      ? 'No library items match that search.'
      : state.activeLibraryTab === 'favorites'
        ? 'No favorites yet. Add a loop from Discover.'
        : state.activeLibraryTab === 'custom'
          ? 'Your imported chord sheets will appear here.'
          : 'No recent practice yet. Start a loop from Discover.';
    dom.library.append(empty);
    return;
  }

  songs.forEach((song, index) => {
    const row = document.createElement('div');
    row.className = 'library-row';
    row.append(createArt(song, index));
    const copy = document.createElement('div');
    const title = document.createElement('b');
    title.textContent = song.title;
    const artist = document.createElement('small');
    artist.textContent = song.artist || 'Custom chord sheet';
    copy.append(title, artist);
    const chords = document.createElement('strong');
    chords.textContent = `${song.chords.length} chords`;
    const tempo = document.createElement('span');
    tempo.textContent = `${song.bpm || 92} BPM`;
    const play = document.createElement('button');
    play.type = 'button';
    play.className = 'row-play';
    play.dataset.action = 'start-song';
    play.dataset.songId = song.id;
    play.setAttribute('aria-label', `Practice ${song.title}`);
    play.textContent = '▶';
    row.append(copy, chords, tempo, play);
    dom.library.append(row);
  });
}

function parseChordProgression(text) {
  const supported = new Set(Object.keys(audioChordDefinitions));
  const chordCandidate = /^[A-G](?:#|b)?(?:m|min|maj|dim|aug|sus\d*|add\d*)?\d*(?:\/[A-G](?:#|b)?)?$/i;
  const tokens = String(text || '').replace(/[|]/g, ' ').split(/[\s,;]+/).filter(Boolean);
  const chords = [];
  const unsupported = [];
  tokens.forEach((rawToken) => {
    const token = rawToken.replace(/^[()[\]{}]+|[()[\]{}.,;:]+$/g, '');
    if (!token || !chordCandidate.test(token)) return;
    const canonical = normalizeChordName(token);
    if (supported.has(canonical)) chords.push(canonical);
    else unsupported.push(token);
  });
  return { chords, unsupported };
}

function buildProgressionFromInput(text, title, bpm) {
  const parsed = parseChordProgression(text);
  if (!parsed.chords.length) {
    if (parsed.unsupported.length) throw new Error(`Unsupported chords: ${[...new Set(parsed.unsupported)].join(', ')}. Supported: ${Object.keys(audioChordDefinitions).join(', ')}.`);
    throw new Error('No supported chord names found. Enter a progression such as: G Em C D.');
  }
  if (parsed.unsupported.length) {
    throw new Error(`Unsupported chords: ${[...new Set(parsed.unsupported)].join(', ')}. Supported: ${Object.keys(audioChordDefinitions).join(', ')}.`);
  }
  return {
    id: `custom-${Date.now()}`,
    title: String(title || '').trim() || 'My chord progression',
    artist: 'Custom chord sheet',
    bpm: clamp(Math.round(Number(bpm) || 92), 50, 180),
    tuning: 'Standard',
    category: 'Custom',
    style: 'Strumming',
    chords: parsed.chords
  };
}

function addCustomSong(song) {
  const stored = {
    id: song.id,
    title: song.title,
    artist: song.artist,
    bpm: song.bpm,
    tuning: song.tuning,
    category: 'Custom',
    style: song.style || 'Strumming',
    chords: song.chords.map((entry) => typeof entry === 'string' ? entry : { name: entry.name, duration: entry.duration || 4 })
  };
  state.library.customSongs = [stored, ...state.library.customSongs.filter((entry) => entry.id !== stored.id)].slice(0, 40);
  saveLibrary();
  renderLibrary();
  renderDiscover();
}

function buildPracticeFromForm() {
  try {
    const song = buildProgressionFromInput(dom.compose?.value, dom.composeTitle?.value, dom.composeBpm?.value);
    addCustomSong(song);
    if (!loadSong(song, { remember: true, toast: false })) return;
    showPanel('studio');
    showToast(`Built ${song.title} with ${song.chords.length} chords.`, 'success');
  } catch (error) {
    showToast(error.message, 'error');
    setFeedback('IMPORT NEEDS ATTENTION', 'Check the chord progression', error.message, 'warning');
  }
}

function normalizeImportedSong(raw, fallbackTitle) {
  if (Array.isArray(raw)) return buildProgressionFromInput(raw.map((item) => typeof item === 'string' ? item : item?.name || item?.chord).join(' '), fallbackTitle, 92);
  if (!raw || typeof raw !== 'object') throw new Error('The JSON file must contain an object with a chords array.');
  const sourceChords = Array.isArray(raw.chords) ? raw.chords : [];
  const names = sourceChords.map((item) => typeof item === 'string' ? item : item?.name || item?.chord).filter(Boolean);
  const song = buildProgressionFromInput(names.join(' '), raw.title || fallbackTitle, raw.bpm || 92);
  if (Array.isArray(sourceChords) && sourceChords.some((item) => item && typeof item === 'object' && Number(item.duration) > 0)) {
    song.chords = sourceChords.map((item) => ({ name: typeof item === 'string' ? item : item.name || item.chord, duration: Number(item.duration) || 4 }));
    getVisualizerChords(song);
  }
  song.artist = raw.artist || 'Imported chord sheet';
  song.tuning = raw.tuning || 'Standard';
  return song;
}

async function importChordFile(file) {
  if (!file) return;
  const extension = file.name.split('.').pop().toLowerCase();
  if (!['txt', 'json'].includes(extension)) {
    showToast('This importer supports TXT and JSON chord sheets only. PDF and MIDI parsing are not included yet.', 'warning');
    return;
  }
  try {
    const text = await file.text();
    const song = extension === 'json'
      ? normalizeImportedSong(JSON.parse(text), file.name.replace(/\.[^.]+$/, ''))
      : buildProgressionFromInput(text, file.name.replace(/\.[^.]+$/, ''), 92);
    addCustomSong(song);
    if (loadSong(song, { remember: true, toast: false })) {
      showPanel('studio');
      showToast(`Imported ${song.title}.`, 'success');
    }
  } catch (error) {
    showToast(error instanceof SyntaxError ? 'That JSON file is not valid JSON.' : error.message, 'error');
  } finally {
    if (dom.fileInput) dom.fileInput.value = '';
  }
}

function handleSearchInput(value) {
  dom.searchInputs.forEach((input) => {
    if (input.value !== value) input.value = value;
  });
  renderDiscover(value);
}

function applyPreferences() {
  const preferences = state.preferences;
  document.documentElement.classList.toggle('reduced-motion', Boolean(preferences.reducedMotion));
  if (dom.reducedMotionToggle) dom.reducedMotionToggle.classList.toggle('active', Boolean(preferences.reducedMotion));
  if (dom.reducedMotionToggle) dom.reducedMotionToggle.setAttribute('aria-pressed', String(Boolean(preferences.reducedMotion)));
  if (dom.soundFeedbackToggle) dom.soundFeedbackToggle.classList.toggle('active', Boolean(preferences.soundFeedback));
  if (dom.soundFeedbackToggle) dom.soundFeedbackToggle.setAttribute('aria-pressed', String(Boolean(preferences.soundFeedback)));
  if (dom.micSensitivitySlider) dom.micSensitivitySlider.value = String(preferences.micSensitivity);
  const sensitivityValue = document.getElementById('micSensitivityValue');
  if (sensitivityValue) sensitivityValue.textContent = `${preferences.micSensitivity}%`;
  if (dom.detectionTolerance) {
    $$('.segmented button', dom.detectionTolerance).forEach((button) => {
      const selected = button.dataset.tolerance === preferences.detectionTolerance;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
  }
}

function bindSettings() {
  dom.reducedMotionToggle?.addEventListener('click', () => {
    state.preferences.reducedMotion = !state.preferences.reducedMotion;
    applyPreferences();
    savePreferences();
  });
  dom.soundFeedbackToggle?.addEventListener('click', () => {
    state.preferences.soundFeedback = !state.preferences.soundFeedback;
    applyPreferences();
    savePreferences();
  });
  dom.micSensitivitySlider?.addEventListener('input', (event) => {
    state.preferences.micSensitivity = clamp(Number(event.target.value) || 68, 0, 100);
    savePreferences();
    const output = document.getElementById('micSensitivityValue');
    if (output) output.textContent = `${state.preferences.micSensitivity}%`;
  });
  dom.detectionTolerance?.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-tolerance]');
    if (!button) return;
    state.preferences.detectionTolerance = button.dataset.tolerance;
    applyPreferences();
    savePreferences();
    showToast(`${button.textContent.trim()} timing tolerance selected.`);
  });
}

function bindEvents() {
  window.addEventListener('pagehide', () => saveStats(true));
  dom.navItems.forEach((item) => item.addEventListener('click', () => showPanel(item.dataset.section)));
  dom.menuToggle?.addEventListener('click', () => {
    dom.sidebar?.classList.toggle('open');
    dom.menuToggle.setAttribute('aria-expanded', String(Boolean(dom.sidebar?.classList.contains('open'))));
  });
  $('#changeSong')?.addEventListener('click', () => showPanel('discover'));

  dom.beginnerMode?.addEventListener('click', () => setPracticeMode('beginner'));
  dom.proMode?.addEventListener('click', () => setPracticeMode('pro'));
  dom.playButton?.addEventListener('click', playFromUserAction);
  dom.restartButton?.addEventListener('click', () => {
    clearPlaybackTimers();
    clearCheckpointState();
    visualizer?.restart?.();
    state.isPlaying = false;
    syncPositionFromVisualizer();
    setFeedback('READY TO RESTART', 'Back to the first chord', 'Press play when you are ready.');
  });
  dom.previousChord?.addEventListener('click', () => navigateChord(-1));
  dom.nextChordButton?.addEventListener('click', () => navigateChord(1));

  dom.bpmSlider?.addEventListener('input', (event) => {
    state.bpm = clamp(Math.round(Number(event.target.value) || 92), 50, 180);
    visualizer?.setBPM?.(state.bpm);
    updateTransportUI();
    updateTelemetry();
    startMetronome();
  });
  dom.speedSelector?.addEventListener('click', () => {
    const speeds = [1, 1.25, 1.5, 0.75];
    const current = speeds.indexOf(state.playbackSpeed);
    state.playbackSpeed = speeds[(current + 1) % speeds.length];
    visualizer?.setSpeed?.(state.playbackSpeed);
    updateTransportUI();
    startMetronome();
  });
  dom.volumeSlider?.addEventListener('input', (event) => {
    state.volume = clamp(Number(event.target.value) / 100, 0, 1);
  });
  dom.metronomeToggle?.addEventListener('click', () => {
    state.metronomeEnabled = !state.metronomeEnabled;
    updateTransportUI();
    if (state.metronomeEnabled) startMetronome();
    else stopMetronome();
  });
  dom.countInToggle?.addEventListener('click', () => {
    state.countInEnabled = !state.countInEnabled;
    updateTransportUI();
  });

  [dom.micButton, dom.tunerMicButton].filter(Boolean).forEach((button) => button.addEventListener('click', connectMicrophone));
  dom.searchInputs.forEach((input) => input.addEventListener('input', (event) => handleSearchInput(event.target.value)));
  dom.searchResults?.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const song = findSong(button.dataset.songId);
    if (button.dataset.action === 'start-song' && song) loadSong(song);
    if (button.dataset.action === 'favorite-song') toggleFavorite(button.dataset.songId);
  });

  $$('.filter-pills button').forEach((button, index) => {
    button.dataset.filter = ['all', 'beginner', 'fingerstyle'][index] || 'all';
    button.addEventListener('click', () => {
      activeDiscoverCategory = button.dataset.filter;
      $$('.filter-pills button').forEach((candidate) => {
        const selected = candidate === button;
        candidate.classList.toggle('selected', selected);
        candidate.setAttribute('aria-pressed', String(selected));
      });
      renderDiscover();
    });
  });

  $$('.library-tabs button').forEach((button, index) => {
    button.dataset.libraryTab = ['recently', 'favorites', 'custom'][index] || 'recently';
    button.addEventListener('click', () => {
      state.activeLibraryTab = button.dataset.libraryTab;
      renderLibrary();
    });
  });
  dom.librarySearch?.addEventListener('input', () => renderLibrary());
  dom.library?.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action="start-song"]');
    if (!button) return;
    const song = findSong(button.dataset.songId);
    if (song) loadSong(song);
  });

  dom.buildPracticeButton?.addEventListener('click', buildPracticeFromForm);
  dom.fileInput?.addEventListener('change', (event) => importChordFile(event.target.files?.[0]));
  dom.dropzone?.addEventListener('dragover', (event) => {
    event.preventDefault();
    dom.dropzone.classList.add('drag-over');
  });
  dom.dropzone?.addEventListener('dragleave', () => dom.dropzone.classList.remove('drag-over'));
  dom.dropzone?.addEventListener('drop', (event) => {
    event.preventDefault();
    dom.dropzone.classList.remove('drag-over');
    importChordFile(event.dataTransfer?.files?.[0]);
  });
  $('#browseChordFile')?.addEventListener('click', () => dom.fileInput?.click());

  $$('.strings button').forEach((button, index) => button.addEventListener('click', () => {
    $$('.strings button').forEach((item) => {
      const selected = item === button;
      item.classList.toggle('active', selected);
      item.setAttribute('aria-pressed', String(selected));
    });
    selectedTuningString = Number(button.dataset.stringNumber) || (6 - index);
    const target = audioEngine?.getTuning?.()?.strings?.find((item) => item.number === selectedTuningString);
    if (dom.tunerStatus) dom.tunerStatus.textContent = `Target ${target?.name || button.textContent.trim()} selected. Play that string to tune it.`;
  }));

  document.addEventListener('keydown', (event) => {
    const target = event.target;
    const editing = target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      dom.searchInputs[0]?.focus();
    } else if (!editing && event.code === 'Space' && !state.tunerActive && $('.section.active')?.dataset.panel === 'studio') {
      event.preventDefault();
      playFromUserAction();
    } else if (!editing && $('.section.active')?.dataset.panel === 'studio' && event.key === 'ArrowLeft') {
      event.preventDefault();
      navigateChord(-1);
    } else if (!editing && $('.section.active')?.dataset.panel === 'studio' && event.key === 'ArrowRight') {
      event.preventDefault();
      navigateChord(1);
    }
  });
}

function navigateChord(delta) {
  if (!visualizer?.getState) return;
  clearPlaybackTimers();
  clearCheckpointState();
  visualizer.pause();
  const current = visualizer.getState();
  const length = Math.max(1, Number(current.timelineLength) || 1);
  const nextIndex = (Number(current.currentIndex) + delta + length) % length;
  visualizer.seekToChord?.(nextIndex);
  visualizer.pause();
  syncPositionFromVisualizer();
  state.expectedChord = state.currentChord;
  const chord = makeVisualizerChord(state.currentChord, 4);
  state.expectedVoicing = chord?.notes.map((note) => note.fret) || null;
  setFeedback('MANUAL NAVIGATION', `Selected ${state.currentChord}`, 'Press play to bring this chord to PLAY HERE.');
  setPauseMessage(false);
}

function waitForVisualizer(maxAttempts = 40) {
  return new Promise((resolve) => {
    let attempts = 0;
    const check = () => {
      if (window.GuitarVisualizer?.getState && window.GuitarVisualizer?.setSong) return resolve(window.GuitarVisualizer);
      attempts += 1;
      if (attempts >= maxAttempts) return resolve(null);
      window.setTimeout(check, 25);
    };
    check();
  });
}

async function initializeAudioEngine() {
  let audioModule;
  try {
    audioModule = await import('./audioEngine.js');
  } catch (error) {
    console.error('STELLA: audioEngine.js could not be imported.', error);
    setFeedback('AUDIO ENGINE MISSING', 'Microphone features unavailable', 'The practice lane and local chord tools can still be used. Check that audioEngine.js is beside app.js.', 'warning');
    updateMicUI('Audio engine missing');
    return;
  }
  if (typeof audioModule.AudioEngine !== 'function') {
    console.error('STELLA: audioEngine.js does not export AudioEngine.');
    showAudioError({ code: 'UNSUPPORTED', message: 'The audio engine export is missing.', fatal: true });
    return;
  }
  AudioEngineClass = audioModule.AudioEngine;
  audioEvents = audioModule.EVENTS || null;
  audioModes = audioModule.MODES || null;
  audioChordDefinitions = audioModule.CHORDS || {};
  if (!audioEvents || !audioModes || !audioChordDefinitions || !Object.keys(audioChordDefinitions).length) {
    console.error('STELLA: required audio engine exports are incomplete.');
    showAudioError({ code: 'UNSUPPORTED', message: 'The audio engine is missing required exports.', fatal: true });
    return;
  }

  // Exactly one engine instance for the lifetime of this page.
  audioEngine = new AudioEngineClass();
  connectAudioEvents();
  const supported = AudioEngineClass.isSupported();
  if (!supported) {
    updateMicUI('Mic unsupported');
    if (dom.feedbackStatus) dom.feedbackStatus.textContent = 'Microphone unavailable';
    if (dom.feedbackDetail) dom.feedbackDetail.textContent = 'Use HTTPS or localhost in a browser with microphone and Web Audio support.';
  } else {
    updateMicUI('Mic ready');
  }
  if (audioModes.CHORD) {
    try { audioEngine.setMode(audioModes.CHORD); state.audioMode = audioModes.CHORD; } catch (error) { console.warn(error); }
  }
}

function validateDom() {
  const requiredCanvases = ['waterfallCanvas', 'fretboardCanvas'];
  requiredCanvases.forEach((id) => {
    if (!document.getElementById(id)) console.warn(`STELLA: #${id} is missing; the visualizer cannot render.`);
  });
  if (!dom.panels.length) console.warn('STELLA: no [data-panel] sections were found.');
  if (!dom.navItems.length) console.warn('STELLA: no [data-section] navigation controls were found.');
}

async function boot() {
  if (booted) return;
  booted = true;
  loadSavedData();
  validateDom();
  applyPreferences();
  bindEvents();
  updateStatsUI();
  updateTransportUI();

  const [readyVisualizer] = await Promise.all([waitForVisualizer(), initializeAudioEngine()]);
  visualizer = readyVisualizer;
  state.visualizerReady = Boolean(visualizer);

  if (!visualizer) {
    setFeedback('VISUALIZER UNAVAILABLE', 'Practice lane could not load', 'Check visualizer.js and confirm it is loaded before app.js.', 'warning');
    if (dom.playButton) dom.playButton.disabled = true;
    state.ready = true;
    emit('app-ready', { visualizer: false });
    return;
  }

  const defaultSong = SAMPLE_SONGS.find((song) => song.id === 'drill-open-warmup') || SAMPLE_SONGS[0];
  loadSong(defaultSong, { remember: false, openStudio: false, toast: false, emit: false });
  visualizer.onCheckpoint?.(pauseForCheckpoint);
  showPanel('dashboard');
  renderDiscover('');
  renderLibrary();
  updateStatsUI();
  syncPositionFromVisualizer();
  updateTelemetry();
  updateMicUI(state.microphoneConnected ? 'Mic connected' : 'Mic ready');

  updateTimer();
  if (state.preferences.defaultMode === 'pro') setPracticeMode('pro');
  state.ready = true;
  emit('app-ready', {});
}

function updateTimer() {
  if (telemetryTimer !== null) window.clearInterval(telemetryTimer);
  telemetryTimer = window.setInterval(updateTelemetry, 250);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}

// Public, intentionally small integration surface for debugging and future UI.
const publicApi = {
  state,
  loadSong,
  showPanel,
  connectMicrophone,
  getPracticeStats,
  resetPracticeStats() {
    state.mistakes = 0;
    state.attempts = 0;
    state.correctChords = 0;
    state.currentStreak = 0;
    state.bestStreak = 0;
    state.practiceSeconds = 0;
    state.dailyPractice = {};
    updateStatsUI();
    saveStats(true);
    showToast('Practice statistics reset.');
  },
  getAudioStatus() { return audioEngine?.getStatus?.() || null; },
  getVisualizerState() { return visualizer?.getState?.() || null; },
  parseChordProgression,
  canvas: document.getElementById('waterfallCanvas'),

  // ---- STELLA integration surface (used by ./stella/*.js) ----
  findSong,
  getCurrentSong: () => state.currentSong,
  getLibrary: () => state.library,
  getSupportedChords: () => Object.keys(audioChordDefinitions),
  getChordInfo: (name) => audioChordDefinitions[normalizeChordName(name)] || null,
  setPracticeMode,
  showToast,
  registerSongs(songs = []) {
    songs.forEach((song) => { if (song?.id) externalSongs.set(song.id, song); });
    renderDiscover();
    renderLibrary();
  },
  unregisterSong(songId) { externalSongs.delete(songId); renderDiscover(); renderLibrary(); },
  /** Replace local state with data loaded from the signed-in account (or guest store). */
  hydrate(data = {}) {
    if (Array.isArray(data.favorites)) state.library.favorites = data.favorites.filter((id) => typeof id === 'string');
    if (Array.isArray(data.customSongs)) state.library.customSongs = data.customSongs.filter((song) => song && typeof song.id === 'string' && Array.isArray(song.chords));
    if (Array.isArray(data.recentlyPlayed)) state.library.recentlyPlayed = data.recentlyPlayed.filter((id) => typeof id === 'string').slice(0, 12);
    if (data.stats && typeof data.stats === 'object') {
      const s = data.stats;
      state.mistakes = Math.max(0, Number(s.mistakes) || 0);
      state.attempts = Math.max(0, Number(s.attempts) || 0);
      state.correctChords = Math.max(0, Number(s.correctChords) || 0);
      state.currentStreak = 0;
      state.bestStreak = Math.max(0, Number(s.bestStreak) || 0);
      state.practiceSeconds = Math.max(0, Number(s.practiceSeconds) || 0);
      state.dailyPractice = s.dailyPractice && typeof s.dailyPractice === 'object' ? { ...s.dailyPractice } : {};
      lastChartSnapshot = '';
      writeStorage(STORAGE_KEYS.stats, getPracticeStats());
    }
    writeStorage(STORAGE_KEYS.library, state.library);
    renderDiscover();
    renderLibrary();
    updateStatsUI();
  },
  /** Jump to a chord without autoplaying (used to resume a saved session). */
  seekToChord(index) {
    if (!visualizer?.seekToChord) return false;
    clearPlaybackTimers();
    clearCheckpointState();
    visualizer.pause();
    visualizer.seekToChord(index);
    visualizer.pause();
    syncPositionFromVisualizer();
    state.expectedChord = state.currentChord;
    setPauseMessage(false);
    return true;
  },
  /** Guitar-only microphone checking: other instruments practise in Pro (free-running) mode. */
  setBeginnerAvailable(available, reason = '') {
    if (dom.beginnerMode) {
      dom.beginnerMode.disabled = !available;
      dom.beginnerMode.title = available ? '' : reason;
    }
    if (!available && state.mode === 'beginner') setPracticeMode('pro');
  }
};
window.STELLA = publicApi;
window['GUITARR'+'R'] = publicApi; // legacy name, kept so older notes and bookmarklets still work
