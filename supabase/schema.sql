-- STELLA database schema for Supabase.
-- Run once in: Supabase Dashboard → SQL Editor → New query → paste → Run.
-- Safe to re-run: every statement is idempotent.

-- ---------------------------------------------------------------- tables

create table if not exists public.profiles (
  id            uuid primary key references auth.users (id) on delete cascade,
  display_name  text not null default '',
  instrument    text not null default 'guitar',
  level         text not null default 'beginner' check (level in ('beginner','intermediate','advanced')),
  onboarded     boolean not null default false,
  last_session  jsonb,                          -- {songId, songTitle, chordIndex, bpm, mode, updatedAt}
  stats         jsonb not null default '{}'::jsonb,       -- cumulative totals + daily practice seconds
  chord_stats   jsonb not null default '{}'::jsonb,       -- {"Em": {"ok": 12, "miss": 3}, ...}
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table if not exists public.favorites (
  user_id    uuid not null references auth.users (id) on delete cascade,
  song_id    text not null,
  song       jsonb not null,                    -- snapshot so non-catalog songs can be re-listed
  created_at timestamptz not null default now(),
  primary key (user_id, song_id)
);

create table if not exists public.practice_sessions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  song_id     text not null,
  song_title  text not null,
  instrument  text not null default 'guitar',
  seconds     integer not null default 0 check (seconds >= 0),
  attempts    integer not null default 0 check (attempts >= 0),
  correct     integer not null default 0 check (correct >= 0),
  mistakes    integer not null default 0 check (mistakes >= 0),
  accuracy    integer not null default 0 check (accuracy between 0 and 100),
  created_at  timestamptz not null default now()
);
create index if not exists practice_sessions_user_created on public.practice_sessions (user_id, created_at desc);

create table if not exists public.song_progress (
  user_id         uuid not null references auth.users (id) on delete cascade,
  song_id         text not null,
  song_title      text not null,
  percent         integer not null default 0 check (percent between 0 and 100),
  verified_chords integer not null default 0 check (verified_chords >= 0),
  best_accuracy   integer not null default 0 check (best_accuracy between 0 and 100),
  last_practiced  timestamptz not null default now(),
  primary key (user_id, song_id)
);

create table if not exists public.completed_lessons (
  user_id      uuid not null references auth.users (id) on delete cascade,
  song_id      text not null,
  song_title   text not null,
  completed_at timestamptz not null default now(),
  primary key (user_id, song_id)
);

create table if not exists public.user_songs (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  client_id   text,                                    -- app-side id, keeps favourites pointing at sheets
  kind        text not null check (kind in ('upload','sheet')),
  title       text not null,
  artist      text not null default '',
  bpm         integer not null default 92 check (bpm between 30 and 300),
  notes       text not null default '',
  sheet_text  text not null default '',
  chords      jsonb not null default '[]'::jsonb,      -- practice-ready chord names
  audio_path  text,                                    -- storage object path inside bucket user-audio
  audio_name  text,
  audio_type  text,
  audio_size  bigint,
  created_at  timestamptz not null default now()
);
create index if not exists user_songs_user_created on public.user_songs (user_id, created_at desc);
create unique index if not exists user_songs_client on public.user_songs (user_id, client_id);  -- NULLs stay distinct, so uploads (no client_id) are unaffected

-- ---------------------------------------------------------------- row level security
-- Every row belongs to exactly one user and is invisible to everyone else.

alter table public.profiles          enable row level security;
alter table public.favorites         enable row level security;
alter table public.practice_sessions enable row level security;
alter table public.song_progress     enable row level security;
alter table public.completed_lessons enable row level security;
alter table public.user_songs        enable row level security;

do $$
declare t text;
begin
  foreach t in array array['favorites','practice_sessions','song_progress','completed_lessons','user_songs'] loop
    execute format('drop policy if exists "%1$s_owner" on public.%1$s', t);
    execute format('create policy "%1$s_owner" on public.%1$s for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id)', t);
  end loop;
end $$;

drop policy if exists "profiles_owner" on public.profiles;
create policy "profiles_owner" on public.profiles
  for all to authenticated using (auth.uid() = id) with check (auth.uid() = id);

-- ---------------------------------------------------------------- profile on signup

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(nullif(new.raw_user_meta_data ->> 'display_name', ''), split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------- private audio bucket
-- Files live at  <user id>/<random>-<filename>  and are only readable by that user.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('user-audio', 'user-audio', false, 26214400,
        array['audio/mpeg','audio/mp3','audio/wav','audio/x-wav','audio/wave','audio/mp4','audio/x-m4a','audio/aac','audio/ogg','audio/webm','audio/flac'])
on conflict (id) do update set file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types, public = false;

do $$
declare op text;
begin
  foreach op in array array['select','insert','update','delete'] loop
    execute format('drop policy if exists "user_audio_%s" on storage.objects', op);
  end loop;
end $$;

create policy "user_audio_select" on storage.objects for select to authenticated
  using (bucket_id = 'user-audio' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "user_audio_insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'user-audio' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "user_audio_update" on storage.objects for update to authenticated
  using (bucket_id = 'user-audio' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "user_audio_delete" on storage.objects for delete to authenticated
  using (bucket_id = 'user-audio' and (storage.foldername(name))[1] = auth.uid()::text);
