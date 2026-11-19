/*
 * STELLA local / Node-host server — Node 18+, no npm dependencies.
 * Serves ./public and the /api routes from ./lib/api.js (the same handlers the
 * Vercel functions in ./api use). Run with:  npm start
 */
import http from 'node:http';
import { existsSync, statSync, createReadStream } from 'node:fs';
import path from 'node:path';
import { ROOT, CONFIG, supabaseConfigured } from './lib/config.js';
import { aiConfigured, aiProvider, aiModel } from './lib/ai.js';
import { send, handleChat, handleConfig, handleHealth, handleSongSearch } from './lib/api.js';

const PUBLIC = path.join(ROOT, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.ico': 'image/x-icon' };

function securityHeaders() {
  const sb = CONFIG.supabaseUrl; const sbWs = sb ? sb.replace(/^http/, 'ws') : '';
  const csp = ["default-src 'self'", "script-src 'self' https://cdn.jsdelivr.net", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com", 'font-src https://fonts.gstatic.com',
    "img-src 'self' data: blob:", `media-src 'self' blob: ${sb}`.trim(), `connect-src 'self' ${sb} ${sbWs}`.trim(), "object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'", "form-action 'self'"].join('; ');
  return { 'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Permissions-Policy': 'microphone=(self), camera=(), geolocation=()' };
}

const API = { '/api/health': handleHealth, '/api/config': handleConfig, '/api/songs/search': handleSongSearch, '/api/chat': handleChat };

function serveStatic(req, res, pathname) {
  const rel = decodeURIComponent(pathname).replace(/^\/+/, '') || 'index.html';
  const file = path.join(PUBLIC, rel);
  const inside = file.startsWith(PUBLIC + path.sep);
  if (!inside || !existsSync(file) || !statSync(file).isFile()) {
    if (!path.extname(rel) && req.headers.accept?.includes('text/html')) return serveFile(res, path.join(PUBLIC, 'index.html'));
    return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8', ...securityHeaders() });
  }
  return serveFile(res, file);
}
function serveFile(res, file) {
  res.writeHead(200, { ...securityHeaders(), 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (pathname.startsWith('/api/')) {
      const handler = API[pathname];
      if (!handler) return send(res, 404, { error: 'Not found.' }, securityHeaders());
      return await handler(req, res);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', { 'Content-Type': 'text/plain; charset=utf-8' });
    return serveStatic(req, res, pathname);
  } catch (error) {
    if (!error.status) console.error('[server]', error);
    if (!res.headersSent) send(res, error.status || 500, { error: error.status ? error.message : 'Something went wrong on the server.' });
    else res.end();
  }
});

server.listen(CONFIG.port, CONFIG.host, () => {
  const tick = (ok) => (ok ? '✓' : '✗');
  console.log(`\n  STELLA running at http://${CONFIG.host === '127.0.0.1' ? 'localhost' : CONFIG.host}:${CONFIG.port}\n`);
  console.log(`  ${tick(supabaseConfigured)} Accounts & database (Supabase)${supabaseConfigured ? '' : '   → set SUPABASE_URL and SUPABASE_ANON_KEY; until then only guest mode works'}`);
  console.log(`  ${tick(aiConfigured)} Stella assistant${aiConfigured ? ` (${aiProvider} · ${aiModel})` : '   → set GEMINI_API_KEY (free from Google AI Studio)'}`);
  console.log(`  ${tick(CONFIG.songSearch)} Song metadata search (MusicBrainz)${!CONFIG.songSearch ? '   (switched off)' : CONFIG.contact ? '' : '   → tip: set MUSICBRAINZ_CONTACT to your email (their usage policy)'}\n`);
});
