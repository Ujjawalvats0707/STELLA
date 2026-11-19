/* Shared configuration. Reads .env for local development; on Vercel the same
 * names come from Project Settings → Environment Variables. */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadDotEnv() {
  const file = path.join(ROOT, '.env');
  if (!existsSync(file)) return;
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (!(key in process.env)) process.env[key] = value;
  }
}
loadDotEnv();

const env = process.env;
const modelId = (value, fallback) => {
  const id = String(value || fallback).trim().replace(/^models\//, '');
  return /^[\w.\-]+$/.test(id) ? id : fallback;
};

export const CONFIG = {
  port: Number(env.PORT) || 3000,
  host: env.HOST || '127.0.0.1',
  // Accepts STELLA's names or the Next.js / Supabase-dashboard names. The anon and publishable keys are both public by design.
  supabaseUrl: (env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, ''),
  supabaseAnonKey: env.SUPABASE_ANON_KEY || env.SUPABASE_PUBLISHABLE_KEY || env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '',
  // Assistant. AI_PROVIDER = "gemini" | "anthropic"; if unset, whichever key is present is used (Gemini first).
  aiProvider: (env.AI_PROVIDER || '').toLowerCase(),
  geminiKey: env.GEMINI_API_KEY || '',
  // "gemini-flash-latest" is Google's rolling alias, so it survives model retirements. Override with GEMINI_MODEL.
  geminiModel: modelId(env.GEMINI_MODEL, 'gemini-flash-latest'),
  geminiBase: (env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com').replace(/\/+$/, ''),
  anthropicKey: env.ANTHROPIC_API_KEY || '',
  anthropicModel: modelId(env.ANTHROPIC_MODEL, 'claude-sonnet-5-5'),
  anthropicBase: (env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/+$/, ''),
  songSearch: (env.SONG_SEARCH || 'musicbrainz').toLowerCase() === 'musicbrainz',
  contact: env.MUSICBRAINZ_CONTACT || ''
};
export const supabaseConfigured = Boolean(CONFIG.supabaseUrl && CONFIG.supabaseAnonKey);
