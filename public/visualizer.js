/* GUITARRR chord-lane renderer. Owns both canvases and the playback clock. */
(() => {
  'use strict';

  const waterfallCanvas = document.getElementById('waterfallCanvas');
  const fretboardCanvas = document.getElementById('fretboardCanvas');
  if (!waterfallCanvas || !fretboardCanvas) {
    console.error('GUITARRR: waterfallCanvas and fretboardCanvas are required.');
    window.GuitarVisualizer = null;
    return;
  }

  const ctx = waterfallCanvas.getContext('2d');
  const fretCtx = fretboardCanvas.getContext('2d');
  if (!ctx || !fretCtx) {
    console.error('GUITARRR: this browser could not create the canvas rendering contexts.');
    window.GuitarVisualizer = null;
    return;
  }

  const STRINGS = ['E', 'A', 'D', 'G', 'B', 'e'];
  const COLORS = { green: '#e6d6b4', purple: '#c08a66', text: '#9a8e7a' };
  const DEMO_SONG = [
    { name: 'Em', duration: 4, notes: [{ string: 0, fret: 0 }, { string: 1, fret: 2 }, { string: 2, fret: 2 }, { string: 3, fret: 0 }, { string: 4, fret: 0 }, { string: 5, fret: 0 }] },
    { name: 'G', duration: 4, notes: [{ string: 0, fret: 3 }, { string: 1, fret: 2 }, { string: 2, fret: 0 }, { string: 3, fret: 0 }, { string: 4, fret: 0 }, { string: 5, fret: 3 }] },
    { name: 'C', duration: 4, notes: [{ string: 0, fret: -1 }, { string: 1, fret: 3 }, { string: 2, fret: 2 }, { string: 3, fret: 0 }, { string: 4, fret: 1 }, { string: 5, fret: 0 }] },
    { name: 'D', duration: 4, notes: [{ string: 0, fret: -1 }, { string: 1, fret: -1 }, { string: 2, fret: 0 }, { string: 3, fret: 2 }, { string: 4, fret: 3 }, { string: 5, fret: 2 }] }
  ];

  let width = 0;
  let height = 0;
  let dpr = 1;
  let bpm = 92;
  let speed = 1;
  let elapsedTime = 0;
  let lastFrame = 0;
  let animationId = null;
  let isPlaying = false;
  let timeline = [];
  let songDuration = 1;
  let checkpointPending = true;
  let checkpointRevision = 0;
  let lastCheckpointToken = null;
  const checkpointListeners = new Set();

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const currentBeat = () => elapsedTime / (60 / bpm);
  const positiveModulo = (value, divisor) => ((value % divisor) + divisor) % divisor;

  function buildTimeline(song) {
    let beat = 0;
    timeline = song.map((chord, index) => {
      const duration = Math.max(0.25, Number(chord.duration) || 4);
      const item = { ...chord, duration, startBeat: beat, endBeat: beat + duration, index };
      beat = item.endBeat;
      return item;
    });
    songDuration = Math.max(beat, 1);
  }

  function currentItem() {
    if (!timeline.length) return null;
    const beat = positiveModulo(currentBeat(), songDuration);
    return timeline.find((item) => beat >= item.startBeat && beat < item.endBeat) || timeline[0];
  }

  function nextItem(item) {
    if (!item || !timeline.length) return null;
    return timeline[(item.index + 1) % timeline.length] || timeline[0];
  }

  function geometry() {
    const left = width < 600 ? 76 : 112;
    const right = 18;
    const top = 30;
    const bottom = Math.max(top + 6, height - 32);
    return {
      left,
      right,
      top,
      bottom,
      lane: Math.max(1, (bottom - top) / 6),
      checkpointX: left + Math.max(120, (width - left - right) * 0.25)
    };
  }

  function resizeCanvas(canvas, context) {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width || canvas.clientWidth || 1);
    const h = Math.max(1, rect.height || canvas.clientHeight || 1);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { width: w, height: h };
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const mainSize = resizeCanvas(waterfallCanvas, ctx);
    width = mainSize.width;
    height = mainSize.height;
    fretCtx.__size = resizeCanvas(fretboardCanvas, fretCtx);
    draw();
  }

  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(resize);
    observer.observe(waterfallCanvas);
    observer.observe(fretboardCanvas);
  } else {
    window.addEventListener('resize', resize, { passive: true });
  }

  function drawBackground() {
    const g = geometry();
    ctx.clearRect(0, 0, width, height);
    const bg = ctx.createLinearGradient(0, 0, width, 0);
    bg.addColorStop(0, '#1f1b17');
    bg.addColorStop(0.28, '#1c1915');
    bg.addColorStop(1, '#231d17');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const glow = ctx.createRadialGradient(g.checkpointX, height / 2, 0, g.checkpointX, height / 2, Math.max(width * 0.45, 1));
    glow.addColorStop(0, 'rgba(230,214,180,.10)');
    glow.addColorStop(1, 'rgba(230,214,180,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = 'rgba(4,5,8,.38)';
    ctx.fillRect(0, 0, g.left, height);

    for (let i = 0; i < 6; i += 1) {
      const y = g.top + g.lane * (i + 0.5);
      ctx.beginPath();
      ctx.moveTo(g.left, y);
      ctx.lineTo(width - g.right, y);
      ctx.strokeStyle = 'rgba(228,232,243,.22)';
      ctx.lineWidth = 1 + i * 0.12;
      ctx.stroke();
      ctx.fillStyle = COLORS.text;
      ctx.font = "500 10px 'DM Mono', monospace";
      ctx.textAlign = 'center';
      ctx.fillText(STRINGS[i], g.left / 2, y + 3);
    }

    for (let x = g.left; x < width; x += 72) {
      ctx.beginPath();
      ctx.moveTo(x, g.top - 12);
      ctx.lineTo(x, g.bottom + 12);
      ctx.strokeStyle = 'rgba(255,255,255,.025)';
      ctx.stroke();
    }

    ctx.save();
    ctx.strokeStyle = COLORS.green;
    ctx.shadowColor = COLORS.green;
    ctx.shadowBlur = 17;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(g.checkpointX, 0);
    ctx.lineTo(g.checkpointX, height);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = COLORS.green;
    ctx.font = "600 9px 'DM Mono', monospace";
    ctx.textAlign = 'center';
    ctx.fillText('PLAY HERE', g.checkpointX, 15);
    ctx.fillStyle = 'rgba(255,255,255,.32)';
    ctx.font = "9px 'DM Mono', monospace";
    ctx.textAlign = 'left';
    ctx.fillText('LOW E', g.left + 12, height - 10);
    ctx.textAlign = 'right';
    ctx.fillText('HIGH E', width - g.right, height - 10);
  }

  function roundedRect(context, x, y, w, h, radius) {
    const r = Math.min(radius, w / 2, h / 2);
    if (typeof context.roundRect === 'function') {
      context.beginPath();
      context.roundRect(x, y, w, h, r);
      return;
    }
    context.beginPath();
    context.moveTo(x + r, y);
    context.arcTo(x + w, y, x + w, y + h, r);
    context.arcTo(x + w, y + h, x, y + h, r);
    context.arcTo(x, y + h, x, y, r);
    context.arcTo(x, y, x + w, y, r);
    context.closePath();
  }

  function drawBlock(note, x, chord, color) {
    if (!note || note.fret < 0) return;
    const g = geometry();
    const laneY = g.top + g.lane * (note.string + 0.5);
    const blockW = Math.max(46, Math.min(100, g.lane * 0.82));
    const blockH = Math.max(20, g.lane * 0.58);
    const y = laneY - blockH / 2;

    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = 15;
    const gradient = ctx.createLinearGradient(x, y, x + blockW, y);
    gradient.addColorStop(0, color);
    gradient.addColorStop(1, color === COLORS.green ? '#b49a62' : '#7a5236');
    ctx.fillStyle = gradient;
    roundedRect(ctx, x, y, blockW, blockH, 6);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(255,255,255,.42)';
    ctx.stroke();
    ctx.fillStyle = '#1f1b17';
    ctx.font = "700 11px 'DM Mono', monospace";
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(note.fret), x + blockW / 2, laneY);
    if (note.string === 0) {
      ctx.font = "700 10px 'Manrope', sans-serif";
      ctx.fillText(chord.name, x + blockW / 2, y - 8);
    }
    ctx.restore();
  }

  function drawNotes() {
    const g = geometry();
    const beat = positiveModulo(currentBeat(), songDuration);
    const secondsPerBeat = 60 / bpm;
    const pixelsPerSecond = Math.max(1, (width - g.checkpointX - g.right) / 8);
    timeline.forEach((chord) => {
      let delta = (chord.startBeat - beat) * secondsPerBeat;
      const loopSeconds = songDuration * secondsPerBeat;
      if (delta < -loopSeconds / 2) delta += loopSeconds;
      if (delta > loopSeconds / 2) delta -= loopSeconds;
      const x = g.checkpointX + delta * pixelsPerSecond;
      if (x < -120 || x > width + 120) return;
      const color = chord.index % 2 === 0 ? COLORS.green : COLORS.purple;
      chord.notes.forEach((note) => drawBlock(note, x, chord, color));
    });
  }

  function drawFretboard(chord) {
    if (!chord || !fretCtx.__size) return;
    const w = fretCtx.__size.width;
    const h = fretCtx.__size.height;
    fretCtx.clearRect(0, 0, w, h);
    fretCtx.fillStyle = '#1c1915';
    fretCtx.fillRect(0, 0, w, h);
    const left = 28;
    const right = w - 20;
    const top = 15;
    const bottom = h - 18;
    const spacing = (bottom - top) / 5;
    const fretW = (right - left) / 5;

    for (let fret = 0; fret <= 5; fret += 1) {
      fretCtx.beginPath();
      fretCtx.moveTo(left + fretW * fret, top);
      fretCtx.lineTo(left + fretW * fret, bottom);
      fretCtx.strokeStyle = fret === 0 ? 'rgba(255,255,255,.6)' : 'rgba(255,255,255,.13)';
      fretCtx.lineWidth = fret === 0 ? 3 : 1;
      fretCtx.stroke();
    }
    for (let index = 0; index < 6; index += 1) {
      const y = top + spacing * index;
      fretCtx.beginPath();
      fretCtx.moveTo(left, y);
      fretCtx.lineTo(right, y);
      fretCtx.strokeStyle = 'rgba(255,255,255,.22)';
      fretCtx.lineWidth = 1 + index * 0.2;
      fretCtx.stroke();
    }

    chord.notes.forEach((note) => {
      const y = top + spacing * note.string;
      if (note.fret < 0) return;
      if (note.fret === 0) {
        fretCtx.strokeStyle = COLORS.green;
        fretCtx.beginPath();
        fretCtx.arc(left - 10, y, 4, 0, Math.PI * 2);
        fretCtx.stroke();
        return;
      }
      const x = left + fretW * (note.fret - 0.5);
      fretCtx.fillStyle = COLORS.green;
      fretCtx.shadowColor = COLORS.green;
      fretCtx.shadowBlur = 10;
      fretCtx.beginPath();
      fretCtx.arc(x, y, 7, 0, Math.PI * 2);
      fretCtx.fill();
      fretCtx.shadowBlur = 0;
      fretCtx.fillStyle = '#1f1b17';
      fretCtx.font = "700 9px 'DM Mono', monospace";
      fretCtx.textAlign = 'center';
      fretCtx.textBaseline = 'middle';
      fretCtx.fillText(String(note.fret), x, y);
    });
  }

  function updateHTML() {
    const current = currentItem();
    const next = nextItem(current);
    if (!current) return;
    const currentElement = document.getElementById('currentChord');
    const nextElement = document.getElementById('nextChordLabel');
    const expectedElement = document.getElementById('expectedChord');
    const fingeringElement = document.querySelector('.fingering b');
    if (currentElement) {
      currentElement.textContent = current.name;
      const quality = document.createElement('span');
      quality.textContent = /m$/.test(current.name) ? 'minor' : 'major';
      currentElement.append(quality);
    }
    if (nextElement && next) nextElement.textContent = next.name;
    if (expectedElement) expectedElement.textContent = current.name;
    if (fingeringElement) fingeringElement.textContent = current.notes.map((note) => note.fret < 0 ? 'X' : note.fret).join(' · ');
    const sequence = document.querySelector('.sequence');
    if (sequence) sequence.textContent = `${String(current.index + 1).padStart(2, '0')} / ${String(timeline.length).padStart(2, '0')}`;
  }

  function draw() {
    if (!width || !height || !timeline.length) return;
    drawBackground();
    drawNotes();
    updateHTML();
    drawFretboard(currentItem());
  }

  function emitCheckpoint(item, absoluteBeat) {
    const cycle = Math.floor((absoluteBeat + 1e-7) / songDuration);
    const token = `${checkpointRevision}:${cycle}:${item.index}`;
    if (token === lastCheckpointToken) return;
    lastCheckpointToken = token;
    const checkpointTime = Date.now();
    const payload = {
      chord: item,
      index: item.index,
      beat: item.startBeat,
      checkpointBeat: absoluteBeat,
      time: elapsedTime,
      checkpointTime,
      token
    };
    checkpointListeners.forEach((callback) => {
      try { callback(payload); } catch (error) { console.error('GUITARRR checkpoint listener failed:', error); }
    });
  }

  function emitPendingCheckpoint() {
    const item = currentItem();
    if (!item) return;
    const absoluteBeat = currentBeat();
    emitCheckpoint(item, absoluteBeat);
    checkpointPending = false;
  }

  function checkCheckpointCrossings(previousBeat, nextBeat) {
    if (!timeline.length || nextBeat <= previousBeat) return;
    const firstCycle = Math.floor(previousBeat / songDuration);
    const lastCycle = Math.floor(nextBeat / songDuration);
    for (let cycle = firstCycle; cycle <= lastCycle; cycle += 1) {
      for (const item of timeline) {
        const boundary = cycle * songDuration + item.startBeat;
        if (boundary > previousBeat + 1e-7 && boundary <= nextBeat + 1e-7) {
          emitCheckpoint(item, boundary);
          if (!isPlaying) return;
        }
      }
    }
  }

  function animate(timestamp) {
    if (!isPlaying) return;
    if (!lastFrame) lastFrame = timestamp;
    const deltaSeconds = Math.max(0, Math.min((timestamp - lastFrame) / 1000, 0.05));
    const previousBeat = currentBeat();
    elapsedTime += deltaSeconds * speed;
    lastFrame = timestamp;
    draw();
    checkCheckpointCrossings(previousBeat, currentBeat());
    if (isPlaying) animationId = requestAnimationFrame(animate);
  }

  function play() {
    if (isPlaying || !timeline.length) return;
    isPlaying = true;
    lastFrame = 0;
    if (checkpointPending) emitPendingCheckpoint();
    if (isPlaying) animationId = requestAnimationFrame(animate);
    draw();
  }

  function pause() {
    isPlaying = false;
    if (animationId !== null) cancelAnimationFrame(animationId);
    animationId = null;
    lastFrame = 0;
    draw();
  }

  function togglePlayback() {
    if (isPlaying) pause();
    else play();
  }

  function setBPM(value) {
    const beat = currentBeat();
    bpm = clamp(Number(value) || 92, 40, 240);
    elapsedTime = beat * (60 / bpm);
    lastFrame = 0;
    draw();
  }

  function setSpeed(value) {
    speed = clamp(Number(value) || 1, 0.25, 2.5);
    lastFrame = 0;
    return speed;
  }

  function setSong(song) {
    if (!Array.isArray(song) || !song.length) return false;
    if (song.some((chord) => !chord || typeof chord.name !== 'string' || !Array.isArray(chord.notes) || chord.notes.length !== 6)) return false;
    pause();
    buildTimeline(song);
    elapsedTime = 0;
    checkpointRevision += 1;
    lastCheckpointToken = null;
    checkpointPending = true;
    draw();
    return true;
  }

  function seekToBeat(beat) {
    const targetBeat = Math.max(0, Number(beat) || 0);
    const cycle = Math.floor(targetBeat / songDuration);
    const localBeat = positiveModulo(targetBeat, songDuration);
    const targetItem = timeline.find((item) => localBeat >= item.startBeat && localBeat < item.endBeat) || timeline[0];
    // A seek lands on the selected chord's start, so its block is truly on
    // PLAY HERE when the next checkpoint is emitted (never already past it).
    const checkpointBeat = cycle * songDuration + (targetItem?.startBeat || 0);
    elapsedTime = checkpointBeat * (60 / bpm);
    lastFrame = 0;
    checkpointRevision += 1;
    lastCheckpointToken = null;
    checkpointPending = true;
    draw();
  }

  function seekByBeats(delta) {
    seekToBeat(currentBeat() + (Number(delta) || 0));
  }

  function seekToChord(index) {
    const safeIndex = clamp(Math.trunc(Number(index) || 0), 0, Math.max(0, timeline.length - 1));
    const target = timeline[safeIndex];
    if (target) seekToBeat(target.startBeat);
  }

  function restart() {
    pause();
    seekToBeat(0);
  }

  function onCheckpoint(callback) {
    if (typeof callback !== 'function') return () => {};
    checkpointListeners.add(callback);
    return () => checkpointListeners.delete(callback);
  }

  function getState() {
    const current = currentItem();
    const next = nextItem(current);
    return {
      isPlaying,
      bpm,
      speed,
      elapsedTime,
      currentBeat: currentBeat(),
      currentChord: current ? current.name : null,
      nextChord: next ? next.name : null,
      currentIndex: current ? current.index : -1,
      songDuration,
      timelineLength: timeline.length,
      checkpointX: geometry().checkpointX
    };
  }

  window.GuitarVisualizer = {
    play,
    pause,
    togglePlayback,
    setBPM,
    setSpeed,
    setSong,
    seekToBeat,
    seekByBeats,
    seekToChord,
    restart,
    onCheckpoint,
    getState,
    draw
  };

  buildTimeline(DEMO_SONG);
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { resize(); draw(); });
  else resize();
})();
