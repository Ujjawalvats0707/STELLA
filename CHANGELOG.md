# Changelog

## 1.1.2
- Ships with a ready-to-use `.env` pointing at the project's Supabase (URL + publishable key).
  Only `GEMINI_API_KEY` and `MUSICBRAINZ_CONTACT` are left for you to fill in.
- Server also accepts `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
  (and `SUPABASE_PUBLISHABLE_KEY`) so those names can be pasted straight into Vercel.
- No changes to the app, audio engine or visualizer.

## 1.1.1
- Assistant runs on Google's free Gemini API (Claude optional).
- Restructured for Vercel: `public/` site, `api/` functions, shared `lib/`, `vercel.json`.

## 1.0.0
- STELLA redesign built on GUITARRR: accounts, dashboard, onboarding, song search and chord sheets,
  uploads, practice integration, assistant. `audioEngine.js` unmodified.
