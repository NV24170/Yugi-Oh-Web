create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_username_check check (char_length(username) between 3 and 24)
);

create table if not exists public.saved_decks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  deck_key text not null,
  name text not null,
  main_cards jsonb not null default '[]'::jsonb,
  extra_cards jsonb not null default '[]'::jsonb,
  side_cards jsonb not null default '[]'::jsonb,
  deck_json jsonb not null,
  updated_at timestamptz not null default now(),
  unique(owner_id, deck_key)
);

create table if not exists public.deck_cards (
  deck_id uuid not null references public.saved_decks(id) on delete cascade,
  card_id bigint not null,
  section text not null check (section in ('main','extra','side')),
  quantity integer not null check (quantity between 1 and 3),
  primary key (deck_id, card_id, section)
);

create table if not exists public.match_history (
  id uuid primary key default gen_random_uuid(),
  match_id text not null,
  player_id uuid not null references auth.users(id) on delete cascade,
  opponent_id uuid references auth.users(id),
  opponent_name text,
  mode text not null check (mode in ('solo','online')),
  outcome text not null check (outcome in ('win','loss','draw')),
  turns integer not null check (turns >= 1),
  completed_at timestamptz not null,
  server_verified boolean not null default false,
  match_json jsonb,
  unique(player_id, match_id)
);

create table if not exists public.saved_replays (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  replay_id text not null,
  replay_json jsonb not null,
  completed_at timestamptz not null,
  unique(owner_id, replay_id)
);

create table if not exists public.player_statistics (
  player_id uuid primary key references auth.users(id) on delete cascade,
  online_matches integer not null default 0,
  wins integer not null default 0,
  losses integer not null default 0,
  draws integer not null default 0,
  rating integer not null default 1000,
  updated_at timestamptz not null default now()
);

create table if not exists public.rankings (
  player_id uuid primary key references auth.users(id) on delete cascade,
  rating integer not null default 1000,
  wins integer not null default 0,
  losses integer not null default 0,
  season text not null default 'casual',
  updated_at timestamptz not null default now()
);

create table if not exists public.friends (
  requester_id uuid not null references auth.users(id) on delete cascade,
  addressee_id uuid not null references auth.users(id) on delete cascade,
  status text not null check (status in ('pending','accepted','blocked')),
  created_at timestamptz not null default now(),
  primary key (requester_id, addressee_id),
  constraint friends_not_self check (requester_id <> addressee_id)
);

create table if not exists public.matchmaking_records (
  id uuid primary key default gen_random_uuid(),
  player_id uuid not null references auth.users(id) on delete cascade,
  format text not null default 'normal-monster',
  status text not null check (status in ('queued','matched','cancelled','expired')),
  room_code text,
  created_at timestamptz not null default now()
);

create table if not exists public.tournaments (
  id uuid primary key default gen_random_uuid(),
  organizer_id uuid not null references auth.users(id),
  name text not null,
  format text not null default 'normal-monster',
  status text not null check (status in ('draft','open','active','completed','cancelled')),
  starts_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.tournament_entries (
  tournament_id uuid not null references public.tournaments(id) on delete cascade,
  player_id uuid not null references auth.users(id) on delete cascade,
  seed integer,
  eliminated boolean not null default false,
  joined_at timestamptz not null default now(),
  primary key (tournament_id, player_id)
);

create index if not exists saved_decks_owner_updated_idx
  on public.saved_decks(owner_id, updated_at desc);
create index if not exists match_history_player_completed_idx
  on public.match_history(player_id, completed_at desc);
create index if not exists matchmaking_player_status_idx
  on public.matchmaking_records(player_id, status, created_at desc);
create index if not exists rankings_leaderboard_idx
  on public.rankings(season, rating desc);

alter table public.profiles enable row level security;
alter table public.saved_decks enable row level security;
alter table public.deck_cards enable row level security;
alter table public.match_history enable row level security;
alter table public.saved_replays enable row level security;
alter table public.player_statistics enable row level security;
alter table public.rankings enable row level security;
alter table public.friends enable row level security;
alter table public.matchmaking_records enable row level security;
alter table public.tournaments enable row level security;
alter table public.tournament_entries enable row level security;

create policy "profiles_read" on public.profiles
  for select using (true);
create policy "profiles_insert_self" on public.profiles
  for insert with check (auth.uid() = id);
create policy "profiles_update_self" on public.profiles
  for update using (auth.uid() = id) with check (auth.uid() = id);

create policy "decks_owner_all" on public.saved_decks
  for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);

create policy "deck_cards_owner_all" on public.deck_cards
  for all using (
    exists (
      select 1 from public.saved_decks d
      where d.id = deck_cards.deck_id and d.owner_id = auth.uid()
    )
  ) with check (
    exists (
      select 1 from public.saved_decks d
      where d.id = deck_cards.deck_id and d.owner_id = auth.uid()
    )
  );

create policy "match_history_read_own" on public.match_history
  for select using (auth.uid() = player_id);
create policy "match_history_insert_solo_only" on public.match_history
  for insert with check (
    auth.uid() = player_id
    and mode = 'solo'
    and server_verified = false
  );
create policy "match_history_update_solo_only" on public.match_history
  for update using (
    auth.uid() = player_id
    and mode = 'solo'
    and server_verified = false
  )
  with check (
    auth.uid() = player_id
    and mode = 'solo'
    and server_verified = false
  );
create policy "match_history_delete_disabled" on public.match_history
  for delete using (false);

create policy "replays_owner_all" on public.saved_replays
  for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);

create policy "statistics_read" on public.player_statistics
  for select using (true);
create policy "rankings_read" on public.rankings
  for select using (true);

create policy "friends_read_involved" on public.friends
  for select using (auth.uid() = requester_id or auth.uid() = addressee_id);
create policy "friends_request" on public.friends
  for insert with check (auth.uid() = requester_id);
create policy "friends_update_involved" on public.friends
  for update using (auth.uid() = requester_id or auth.uid() = addressee_id)
  with check (auth.uid() = requester_id or auth.uid() = addressee_id);

create policy "matchmaking_own" on public.matchmaking_records
  for all using (auth.uid() = player_id) with check (auth.uid() = player_id);

create policy "tournaments_read" on public.tournaments
  for select using (true);
create policy "tournaments_organizer" on public.tournaments
  for all using (auth.uid() = organizer_id) with check (auth.uid() = organizer_id);

create policy "tournament_entries_read" on public.tournament_entries
  for select using (true);
create policy "tournament_entries_self" on public.tournament_entries
  for insert with check (auth.uid() = player_id);
create policy "tournament_entries_delete_self" on public.tournament_entries
  for delete using (auth.uid() = player_id);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles(id, username)
  values (
    new.id,
    coalesce(
      nullif(trim(new.raw_user_meta_data->>'username'), ''),
      'Duelist_' || substr(replace(new.id::text, '-', ''), 1, 8)
    )
  )
  on conflict (id) do nothing;

  insert into public.player_statistics(player_id) values (new.id)
  on conflict (player_id) do nothing;
  insert into public.rankings(player_id) values (new.id)
  on conflict (player_id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.submit_verified_online_match(
  p_match_id text,
  p_player_id uuid,
  p_opponent_id uuid,
  p_opponent_name text,
  p_outcome text,
  p_turns integer,
  p_completed_at timestamptz
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  rating_delta integer;
begin
  if auth.role() <> 'service_role' then
    raise exception 'server verification required';
  end if;

  insert into public.match_history(
    match_id, player_id, opponent_id, opponent_name, mode,
    outcome, turns, completed_at, server_verified
  )
  values (
    p_match_id, p_player_id, p_opponent_id, p_opponent_name, 'online',
    p_outcome, p_turns, p_completed_at, true
  )
  on conflict (player_id, match_id) do update
  set outcome = excluded.outcome,
      server_verified = true,
      completed_at = excluded.completed_at;

  rating_delta := case p_outcome when 'win' then 16 when 'loss' then -12 else 2 end;

  insert into public.player_statistics(
    player_id, online_matches, wins, losses, draws, rating, updated_at
  )
  values (
    p_player_id, 1,
    case p_outcome when 'win' then 1 else 0 end,
    case p_outcome when 'loss' then 1 else 0 end,
    case p_outcome when 'draw' then 1 else 0 end,
    1000 + rating_delta,
    p_completed_at
  )
  on conflict (player_id) do update
  set online_matches = public.player_statistics.online_matches + 1,
      wins = public.player_statistics.wins + case p_outcome when 'win' then 1 else 0 end,
      losses = public.player_statistics.losses + case p_outcome when 'loss' then 1 else 0 end,
      draws = public.player_statistics.draws + case p_outcome when 'draw' then 1 else 0 end,
      rating = greatest(0, public.player_statistics.rating + rating_delta),
      updated_at = p_completed_at;

  insert into public.rankings(player_id, rating, wins, losses, updated_at)
  select p_player_id,
         greatest(0, 1000 + rating_delta),
         case p_outcome when 'win' then 1 else 0 end,
         case p_outcome when 'loss' then 1 else 0 end,
         p_completed_at
  on conflict (player_id) do update
  set rating = greatest(0, public.rankings.rating + rating_delta),
      wins = public.rankings.wins + case p_outcome when 'win' then 1 else 0 end,
      losses = public.rankings.losses + case p_outcome when 'loss' then 1 else 0 end,
      updated_at = p_completed_at;
end;
$$;

revoke all on function public.submit_verified_online_match(text, uuid, uuid, text, text, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.submit_verified_online_match(text, uuid, uuid, text, text, integer, timestamptz) to service_role;

create or replace view public.leaderboards as
select
  p.username,
  r.rating,
  r.wins,
  r.losses,
  r.season
from public.rankings r
join public.profiles p on p.id = r.player_id
order by r.rating desc, r.wins desc;
