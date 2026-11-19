# STELLA v1.0 v1.1.2

> **Private handoff ZIP:** This local review package intentionally includes your `.env` so the extracted copy can run with your existing configuration. Keep this ZIP private. **Never commit or upload `.env` to GitHub, send it to collaborators, or include it in a public release.** `.gitignore` excludes it. For Vercel, enter the values separately under Project Settings → Environment Variables.


A calm, editorial music-learning platform built on the GUITARRR practice engine.
Live chord feedback for guitar, accounts and saved progress, song search with chord
sheets, personal uploads and an AI practice companion (free Gemini by default).

**v1.1.2:** ships with a ready `.env` (Supabase filled in; add only your Gemini key); also accepts `NEXT_PUBLIC_SUPABASE_*` variable names. See CHANGELOG.md.

**v1.1.1:** assistant now runs on Google's free Gemini API (Claude still selectable);
project restructured so it deploys to Vercel as static files plus three small functions.

## Run it locally (2 minutes, nothing to sign up for)

```bash
node --version        # Node 18+
npm start             # → http://localhost:3000   (no npm install needed)
```
Open `http://localhost:3000` and press **Continue as guest**. Use `localhost` or HTTPS:
the microphone is blocked elsewhere. To enable accounts and the assistant, copy
`.env.example` to `.env` and follow sections 1 and 2.

## The free stack

| Part | Service | Notes |
|---|---|---|
| Hosting | Vercel Hobby | free, personal / non-commercial use only |
| Accounts + database + audio | Supabase free plan | check its current limits and inactivity rules |
| Assistant | Google Gemini API (AI Studio key) | free tier is rate-limited; see privacy note below |
| Song lookup | MusicBrainz | free, no key |

Limits and terms change. Check each provider's pricing page before launch.

## 1. Accounts and database (Supabase)

1. Create a project at <https://supabase.com>.
2. **SQL Editor → New query**, paste all of `supabase/schema.sql`, **Run**. (Safe to re-run.)
   It creates tables, row-level security, a profile-on-signup trigger and a *private* `user-audio` bucket.
3. **Project Settings → API**: copy the Project URL and the **anon/public** key into
   `SUPABASE_URL` and `SUPABASE_ANON_KEY`. **Never use the `service_role` key.**
4. **Authentication → URL Configuration**: set *Site URL* to your address
   (`http://localhost:3000` locally, your Vercel URL when deployed) and add it to the redirect URLs.
5. Optional for testing: turn off *Confirm email* (Authentication → Providers → Email).

Passwords are handled only by Supabase Auth. Every table is protected by row-level security
(`auth.uid() = user_id`), so users cannot read each other's data or audio.
Saved per account: instrument and level, favourites, practice history, per-song progress,
completed lessons, per-chord accuracy, lifetime stats, your chord sheets and uploads, and your
last position (so you can **resume** after logging back in).

## 2. The Stella assistant (free Gemini)

1. Create a key at <https://aistudio.google.com/apikey> (no billing needed).
2. Set `GEMINI_API_KEY`. `GEMINI_MODEL` defaults to Google's rolling alias `gemini-flash-latest`.
   If the assistant says the model was not found, set `GEMINI_MODEL` to a current id from AI Studio.
3. The key stays on the server. Chat requires a signed-in user when Supabase is configured
   (the server verifies the token with Supabase), or localhost when it is not.

Stella can search the built-in catalog and look up song metadata. It cannot browse the web
and is instructed never to print copyrighted lyrics or full chord charts. With no key the
panel says so instead of faking a reply. Prefer Claude? Set `AI_PROVIDER=anthropic` and `ANTHROPIC_API_KEY`.

**Privacy:** on Google's free tier, prompts may be used to improve Google products. The app shows this
notice beside the chat; users are asked not to share personal details.

## 3. Deploy to Vercel

1. Push this folder to a GitHub repo (`.env` is git-ignored, keep it that way).
2. Vercel → **Add New → Project** → import the repo. Leave Framework as *Other*; no build command.
   `vercel.json` already sets the output folder (`public`) and security headers.
3. **Settings → Environment Variables**: add `SUPABASE_URL`, `SUPABASE_ANON_KEY`,
   `GEMINI_API_KEY`, optionally `GEMINI_MODEL`, and `MUSICBRAINZ_CONTACT` (your email).
4. Deploy, then put the Vercel URL into Supabase's Site URL / redirect URLs (step 1.4).
5. Open the site over HTTPS (Vercel provides it) and run the checks in "Honest status".

On Vercel the rate limits and the search cache live in memory per function instance, so they are
only soft protection. The assistant is protected by requiring sign-in. `vercel.json` allows
`https://*.supabase.co` for connections; a custom Supabase domain must be added to its CSP.

## Layout

```
public/            the website (served as static files)
  index.html  style.css  app.js  audioEngine.js  visualizer.js
  stella/          main · store · songs · uploads · assistant · diagrams · catalog · dom
api/               Vercel functions: config · health · chat · songs/search
lib/               shared server code: config · ai (Gemini/Claude) · api handlers
server.js          local / any-Node-host server using the same lib/ handlers
supabase/schema.sql   .env.example   vercel.json
```

`audioEngine.js` and `visualizer.js` still talk only through `app.js`, which announces `stella:*`
events (`song-loaded`, `chord`, `attempt`, `panel`, `favorite-toggled`, `library-changed`, `app-ready`)
that the STELLA modules listen to. Public API: `window.STELLA`.

## Songs, instruments, progress

* **Chord sheets** come only from the built-in public-domain catalog (Amazing Grace, Scarborough Fair,
  Greensleeves, Oh! Susanna, Down in the Valley), original drills, or what the user pastes in
  *My uploads*. Other songs found online show title/artist and link to Ultimate Guitar, Songsterr,
  Chordify and YouTube lessons. Chords are limited to what the engine verifies: C G D A E Am Em Dm.
* **Instruments** live in `public/stella/catalog.js → INSTRUMENTS`. Guitar has live microphone
  checking. Piano, Bass and Drums get chord sheets, instrument-specific diagrams, metronome practice
  and the assistant, but no live checking ("Wait for me" is disabled). Add an instrument by adding an entry.
* **Progress:** a song is *learned* after verified chords equal 5 passes of its length.

## What changed from GUITARRR

* `audioEngine.js`: **not modified** (byte-identical to your original).
* `visualizer.js`: only 10 colour literals changed to the warm palette.
* `app.js`: renamed to STELLA, imports the catalog, adds events and an integration API; removed the
  canned "Muse preview" chat and the four demo progressions (not real charts but carried real song
  names). Local-storage keys changed `guitarr.*` → `stella.*` (old on-device progress not migrated).

## Honest status

Verified here in a headless browser (24 checks, 0 failures): guest flow, onboarding, search, song
pages, diagrams, practice with the real visualizer, fake-mic connection, uploads, persistence,
resume, instrument switch, mobile layout. Server verified against mock Supabase and a mock Gemini
(auth gating, function-calling round trip, error messages, key never exposed), and the `api/`
functions verified in a Vercel-style harness.

**Not verified (no internet in the build environment):** a real Vercel deployment, a real Gemini reply
and its free-tier limits, real Supabase sign-up/RLS/storage, live MusicBrainz results, and real guitar
detection. Please test: sign up, log out and back in, upload audio, ask Stella a question, play a chord.

Known limits: mic-sensitivity slider is stored but the engine has no sensitivity API (timing tolerance
works); alternate tunings unsupported; no PDF/MIDI import; guest data does not migrate to a new account.
