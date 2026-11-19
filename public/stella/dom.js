/* Minimal DOM helpers. Text is always set via textContent, never innerHTML, so
 * song titles, notes and chat replies can never inject markup. */

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

/** h('div', {class:'x', onClick: fn, data:{id:'1'}}, 'text', childEl, [more]) */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'data') Object.entries(value).forEach(([k, v]) => { el.dataset[k] = v; });
    else if (key === 'text') el.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, String(value));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export function setChildren(el, ...children) {
  el.replaceChildren();
  append(el, children);
  return el;
}

export const initials = (name = '') => (name.trim().split(/\s+/).map((p) => p[0]).slice(0, 2).join('') || '♪').toUpperCase();

export function timeAgo(iso) {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '';
  const diff = Date.now() - then;
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'Just now';
  if (min < 60) return `${min} min ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} hr ago`;
  const day = Math.floor(hr / 24);
  if (day === 1) return 'Yesterday';
  if (day < 7) return `${day} days ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function formatMinutes(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export const debounce = (fn, ms = 300) => {
  let t;
  const wrapped = (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
};

/** Render a user-authored chord line. "[Am]word" → chord stacked above the word. Plain lines stay monospace. */
export function chordLine(text) {
  if (!/\[[^\]]+\]/.test(text)) return h('div', { class: 'sheet-line plain' }, text || '\u00a0');
  const parts = [];
  const re = /\[([^\]]+)\]([^[]*)/g;
  const lead = text.slice(0, text.indexOf('['));
  if (lead) parts.push(h('span', { class: 'cl' }, h('b', {}, '\u00a0'), h('i', {}, lead)));
  let m;
  while ((m = re.exec(text))) parts.push(h('span', { class: 'cl' }, h('b', {}, m[1]), h('i', {}, m[2] || '\u00a0')));
  return h('div', { class: 'sheet-line' }, parts);
}
