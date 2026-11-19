# STELLA v1.0

> **STELLA — Music Learning, Reimagined.**

A calm, editorial music-learning platform designed to make practising music more intuitive, interactive and personal.

STELLA brings together live chord feedback for guitar, user accounts and saved progress, song discovery with chord sheets, personal uploads, instrument-specific learning resources and an AI-powered practice companion.

**Release:** v1.0

## Run it locally

Requirements: Node.js 18 or later.

```bash
node --version
npm start
```

Open `http://localhost:3000` and select **Continue as guest**.

Use `localhost` or HTTPS because browser microphone access is restricted on other origins.

To enable accounts and the AI assistant, copy `.env.example` to `.env` and configure the required environment variables.

**Important:** The `.env` file contains private credentials. Never commit it to GitHub or share it with collaborators. The repository includes `.env.example` as a configuration template.

## The technology stack

| Component | Technology | Purpose |
|---|---|---|
| Hosting | Vercel | Website deployment |
| Authentication | Supabase Auth | User registration and login |
| Database | Supabase | User accounts and saved progress |
| Storage | Supabase Storage | Personal audio uploads |
| AI assistant | Google Gemini API | AI-powered practice assistance |
| Song discovery | MusicBrainz | Song metadata and search |

Provider pricing, usage limits and terms may change. Check their official documentation before commercial deployment.

## 1. Accounts and database — Supabase

1. Create a project at https://supabase.com.
2. Open **SQL Editor → New Query**.
3. Paste the contents of `supabase/schema.sql` and run the SQL.
4. Open **Project Settings → API** and copy your Project URL and anon/public key.
5. Configure `SUPABASE_URL` and `SUPABASE_ANON_KEY` in your local `.env` file.
6. Configure authentication redirect URLs under **Authentication → URL Configuration**.

**Security:** Never expose or use the Supabase `service_role` key in frontend code.

The database schema includes user-related tables, row-level security policies, a profile-on-signup trigger and a private `user-audio` storage bucket.

User data is intended to be isolated through Row Level Security (RLS), using authenticated user identity.

Saved information includes:

- Instrument and skill level
- Favourite songs
- Practice history
- Per-song progress
- Completed lessons
- Chord accuracy
- Lifetime statistics
- Personal chord sheets and uploads
- Last saved learning position

## 2. STELLA AI assistant — Gemini

1. Create an API key at https://aistudio.google.com/apikey.
2. Configure `GEMINI_API_KEY` in your local `.env`.
3. Optionally configure `GEMINI_MODEL`. The default configured model is `gemini-flash-latest`.
4. Keep the API key on the server. Never expose it in frontend JavaScript or commit it to GitHub.

The assistant can help users with music-learning questions, search the built-in catalog and look up song metadata.

It is not designed to reproduce copyrighted lyrics or complete copyrighted chord charts.

Without an API key, the application displays an appropriate unavailable message rather than pretending to generate a response.

An alternative AI provider can be configured through the existing backend integration.

**Privacy:** Review the AI provider's data-handling and retention policies before using the assistant with personal information.

## 3. Deploy to Vercel

1. Push the project to a GitHub repository.
2. Open Vercel and select **Add New → Project**.
3. Import the STELLA repository.
4. Keep the Framework Preset as **Other**.
5. Configure the required environment variables under **Project Settings → Environment Variables**.

Required variables include:

```env
SUPABASE_URL=
SUPABASE_ANON_KEY=
GEMINI_API_KEY=
```

Optional configuration:

```env
GEMINI_MODEL=
MUSICBRAINZ_CONTACT=
```

6. Deploy the project.
7. Add the deployed Vercel URL to the Supabase authentication Site URL and redirect URLs.
8. Open the deployed website over HTTPS and test the main application flows.

The project uses `vercel.json` for deployment configuration, routing and security headers.

**Important:** Vercel environment variables are configured separately from your local `.env` file. Never upload `.env` to GitHub.

## 4. Project structure

```text
public/                 Website frontend
  index.html
  style.css
  app.js
  audioEngine.js
  visualizer.js
  stella/               STELLA application modules

api/                    Backend API routes
  config.js
  health.js
  chat.js
  songs/search.js

lib/                    Shared backend logic
  config.js
  ai.js
  api.js

supabase/
  schema.sql

server.js               Local Node.js server
package.json            Project configuration
vercel.json             Vercel deployment configuration
.env.example            Environment variable template
.gitignore              Git exclusions
.vercelignore           Vercel deployment exclusions
```

The audio engine and visualizer communicate with the STELLA application through the frontend integration layer.

The public application API is available through `window.STELLA`.

## 5. Songs, instruments and progress

### Song discovery

STELLA includes a built-in catalog containing selected public-domain songs, original practice drills and user-provided chord sheets.

Song discovery can display song metadata and links to external learning resources, including Ultimate Guitar, Songsterr, Chordify and YouTube.

### Instruments

Available instruments include:

- Guitar
- Piano
- Bass
- Drums

Guitar includes live microphone-based chord checking.

Other instruments provide their available chord sheets, diagrams, metronome practice and assistant functionality. Live chord detection is not available for every instrument.

### Learning progress

STELLA tracks practice activity and learning progress, including verified chord attempts, completed lessons and song progress.

A song is considered learned when its verified chord count reaches five passes of the song's length.

## 6. Project history

STELLA evolved from an earlier project called GUITARRR.

The original audio engine was retained, while the frontend, branding, application structure and integration layer were adapted for STELLA.

The project includes:

- Updated STELLA branding and visual identity
- A warm, editorial interface
- Modular frontend architecture
- Application event integration
- Account and database integration
- AI assistant integration
- Song discovery and instrument catalog
- Saved learning progress

## 7. Testing and verification status

The project has undergone development-stage testing covering areas such as:

- Guest access and onboarding
- Song search and song pages
- Chord diagrams
- Practice interface and visualizer
- Upload functionality
- Local persistence and resume behaviour
- Instrument switching
- Responsive mobile layout
- Backend authentication checks
- AI integration behaviour
- API function handling

**Production verification is still required.**

The following need testing against real services and devices:

- Real Vercel deployment
- Supabase registration and login
- Email verification
- RLS isolation between different user accounts
- Storage upload and access policies
- Cross-device progress synchronization
- Real Gemini API responses and usage limits
- Live MusicBrainz results
- Real-world guitar chord detection

Before public launch, test registration, login, logout, saved progress, uploads, AI assistance and microphone-based practice.

## 8. Known limitations

- Alternate guitar tunings are not supported.
- PDF and MIDI import are not supported.
- The microphone sensitivity setting is stored, but the audio engine does not currently expose a dedicated sensitivity API.
- Guest progress does not automatically migrate to a newly created account.
- Live chord checking is not available for every instrument.

---

**STELLA v1.0**

*Music Learning, Reimagined.*
