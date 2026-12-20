-- Persistence and access-control hardening.
--
-- Non-destructive: no table, column or row is dropped. Existing rows that would fail the
-- new size and username checks are kept (constraints are added NOT VALID, so they apply to
-- new and changed rows only). The only data change is filling match_json where it is NULL
-- on server-verified online results, so those results can sync to the client.
--
-- The migration stops (and changes nothing) if two usernames differ only by letter case;
-- rename one of them first so the case-insensitive unique index can be created.

-- 1. Signup never fails because of the requested username --------------------------------
--
-- The original trigger aborted the whole signup when the requested username was taken or
-- outside 3-24 characters. It now validates the name and falls back to a generated one.

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  requested text := trim(coalesce(new.raw_user_meta_data->>'username', ''));
  compact_id text := replace(new.id::text, '-', '');
  chosen text;
begin
  if requested ~ '^[A-Za-z0-9_]{3,24}$'
     and not exists (select 1 from public.profiles where lower(username) = lower(requested)) then
    chosen := requested;
  else
    chosen := 'Duelist_' || substr(compact_id, 1, 8);
  end if;

  begin
    insert into public.profiles(id, username) values (new.id, chosen)
    on conflict (id) do nothing;
  exception when unique_violation then
    -- A concurrent signup took the name, or the short fallback collided.
    insert into public.profiles(id, username) values (new.id, 'Duelist_' || substr(compact_id, 1, 16))
    on conflict (id) do nothing;
  end;

  insert into public.player_statistics(player_id) values (new.id)
  on conflict (player_id) do nothing;
  insert into public.rankings(player_id) values (new.id)
  on conflict (player_id) do nothing;
  return new;
end;
$$;

-- 2. Usernames: valid format and case-insensitive uniqueness -----------------------------

alter table public.profiles
  add constraint profiles_username_format_check
  check (username ~ '^[A-Za-z0-9_]{3,24}$') not valid;

do $$
begin
  if exists (
    select 1 from public.profiles group by lower(username) having count(*) > 1
  ) then
    -- Fail closed: case-variant names would let one player pose as another.
    raise exception 'profiles contains usernames that differ only by letter case. '
      'Rename the duplicates, then run this migration again.';
  end if;
  create unique index if not exists profiles_username_lower_key
    on public.profiles (lower(username));
end;
$$;

-- 3. Friends: requests start pending; only the addressee answers --------------------------
--
-- Previously the requester could insert or update a request straight to 'accepted'.

drop policy if exists "friends_request" on public.friends;
drop policy if exists "friends_update_involved" on public.friends;

create policy "friends_request_pending" on public.friends
  for insert with check (auth.uid() = requester_id and status = 'pending');
create policy "friends_respond_addressee" on public.friends
  for update using (auth.uid() = addressee_id)
  with check (auth.uid() = addressee_id and status in ('accepted', 'blocked'));
-- The addressee may always remove a row (including a block they set). The requester may
-- withdraw a pending request or end a friendship, but cannot delete a block to re-request.
create policy "friends_delete_involved" on public.friends
  for delete using (
    auth.uid() = addressee_id
    or (auth.uid() = requester_id and status in ('pending', 'accepted'))
  );

-- Only the status column may change, so an answer cannot re-point the request.
revoke update on public.friends from anon, authenticated;
grant update (status) on public.friends to authenticated;

-- 4. Tournament entries only while registration is open -----------------------------------

drop policy if exists "tournament_entries_self" on public.tournament_entries;
create policy "tournament_entries_self_open" on public.tournament_entries
  for insert with check (
    auth.uid() = player_id
    and seed is null
    and eliminated = false
    and exists (
      select 1 from public.tournaments t
      where t.id = tournament_entries.tournament_id and t.status = 'open'
    )
  );

-- 5. Size limits on user-written columns and rows per owner -------------------------------

alter table public.saved_decks
  add constraint saved_decks_size_check
  check (
    char_length(name) between 1 and 80
    and char_length(deck_key) between 1 and 200
    and octet_length(deck_json::text) <= 262144
    and octet_length(main_cards::text) <= 262144
    and octet_length(extra_cards::text) <= 65536
    and octet_length(side_cards::text) <= 65536
  ) not valid;

alter table public.matchmaking_records
  add constraint matchmaking_records_size_check
  check (char_length(format) <= 40 and (room_code is null or char_length(room_code) <= 16)) not valid;

alter table public.tournaments
  add constraint tournaments_size_check
  check (char_length(name) between 1 and 80 and char_length(format) <= 40) not valid;

alter table public.saved_replays
  add constraint saved_replays_size_check
  check (char_length(replay_id) between 1 and 200 and octet_length(replay_json::text) <= 1048576) not valid;

alter table public.match_history
  add constraint match_history_size_check
  check (
    char_length(match_id) between 1 and 200
    and (opponent_name is null or char_length(opponent_name) <= 80)
    and (match_json is null or octet_length(match_json::text) <= 4096)
  ) not valid;

-- Caps rows per owner. AFTER INSERT fires only for rows actually inserted, so an upsert that
-- updates an existing row is never blocked.
create or replace function public.enforce_rows_per_owner()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  owner_column text := tg_argv[0];
  max_rows integer := tg_argv[1]::integer;
  owner_value uuid;
  row_total integer;
begin
  execute format('select ($1).%I', owner_column) into owner_value using new;
  execute format('select count(*) from %I.%I where %I = $1', tg_table_schema, tg_table_name, owner_column)
    into row_total using owner_value;
  if row_total > max_rows then
    raise exception '% allows at most % rows per owner', tg_table_name, max_rows
      using errcode = '54000';
  end if;
  return null;
end;
$$;

drop trigger if exists saved_decks_row_limit on public.saved_decks;
create trigger saved_decks_row_limit after insert on public.saved_decks
  for each row execute function public.enforce_rows_per_owner('owner_id', '500');
drop trigger if exists deck_cards_row_limit on public.deck_cards;
create trigger deck_cards_row_limit after insert on public.deck_cards
  for each row execute function public.enforce_rows_per_owner('deck_id', '150');
drop trigger if exists saved_replays_row_limit on public.saved_replays;
create trigger saved_replays_row_limit after insert on public.saved_replays
  for each row execute function public.enforce_rows_per_owner('owner_id', '500');
drop trigger if exists matchmaking_records_row_limit on public.matchmaking_records;
create trigger matchmaking_records_row_limit after insert on public.matchmaking_records
  for each row execute function public.enforce_rows_per_owner('player_id', '2000');
drop trigger if exists tournaments_row_limit on public.tournaments;
create trigger tournaments_row_limit after insert on public.tournaments
  for each row execute function public.enforce_rows_per_owner('organizer_id', '50');
drop trigger if exists match_history_row_limit on public.match_history;
create trigger match_history_row_limit after insert on public.match_history
  for each row execute function public.enforce_rows_per_owner('player_id', '20000');

-- 6. Account deletion must not be blocked by other players' history ----------------------
--
-- match_history.opponent_id now holds the opponent's account for rated online results.
-- Deleting that account keeps the history row and clears the link. Tournaments go with
-- their organizer, as entries already did.

alter table public.match_history drop constraint if exists match_history_opponent_id_fkey;
alter table public.match_history
  add constraint match_history_opponent_id_fkey
  foreign key (opponent_id) references auth.users(id) on delete set null not valid;

alter table public.tournaments drop constraint if exists tournaments_organizer_id_fkey;
alter table public.tournaments
  add constraint tournaments_organizer_id_fkey
  foreign key (organizer_id) references auth.users(id) on delete cascade not valid;

-- 7. Verified online results: idempotent, and stored in a form the client can sync ---------
--
-- Same signature as before, so existing grants and server calls keep working.
-- A repeated call for an already verified match changes nothing; an unverified row with
-- the same match ID (which a client could plant) is replaced by the verified result.
--
-- Every verified result is kept in match_history. It changes statistics and rating only
-- when it is rated: the server passes the opponent's account only for ranked games between
-- two signed-in accounts, the opponent is a different account, the duel reached turn 3, and
-- the pair has fewer than 5 verified results against each other in the last 24 hours. This
-- stops rating farming with guest, private-room or second accounts.

create or replace function public.online_match_json(
  p_match_id text,
  p_opponent_name text,
  p_outcome text,
  p_turns integer,
  p_completed_at timestamptz
)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select jsonb_build_object(
    'id', p_match_id,
    'mode', 'online',
    'opponent', coalesce(nullif(p_opponent_name, ''), 'Opponent'),
    'outcome', p_outcome,
    'turns', p_turns,
    'completedAt', floor(extract(epoch from p_completed_at) * 1000)::bigint
  )
$$;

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
  changed integer;
  recent_pairings integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'server verification required';
  end if;
  if p_outcome not in ('win', 'loss', 'draw') then
    raise exception 'invalid match outcome: %', p_outcome;
  end if;

  insert into public.match_history(
    match_id, player_id, opponent_id, opponent_name, mode,
    outcome, turns, completed_at, server_verified, match_json
  )
  values (
    p_match_id, p_player_id, p_opponent_id, left(p_opponent_name, 80), 'online',
    p_outcome, p_turns, p_completed_at, true,
    public.online_match_json(p_match_id, left(p_opponent_name, 80), p_outcome, p_turns, p_completed_at)
  )
  on conflict (player_id, match_id) do update
  set opponent_id = excluded.opponent_id,
      opponent_name = excluded.opponent_name,
      mode = 'online',
      outcome = excluded.outcome,
      turns = excluded.turns,
      completed_at = excluded.completed_at,
      server_verified = true,
      match_json = excluded.match_json
  where public.match_history.server_verified = false;

  get diagnostics changed = row_count;
  if changed = 0 then
    return; -- Already recorded as verified: stats were counted the first time.
  end if;

  if p_opponent_id is null or p_opponent_id = p_player_id or p_turns < 3 then
    return; -- Unrated: kept in history only.
  end if;
  select count(*) into recent_pairings
  from public.match_history
  where player_id = p_player_id
    and opponent_id = p_opponent_id
    and server_verified
    and match_id <> p_match_id
    and completed_at > p_completed_at - interval '24 hours';
  if recent_pairings >= 5 then
    return; -- Repeated pairing: kept in history, not rated again today.
  end if;

  rating_delta := case p_outcome when 'win' then 16 when 'loss' then -12 else 2 end;

  insert into public.player_statistics(
    player_id, online_matches, wins, losses, draws, rating, updated_at
  )
  values (
    p_player_id, 1,
    case p_outcome when 'win' then 1 else 0 end,
    case p_outcome when 'loss' then 1 else 0 end,
    case p_outcome when 'draw' then 1 else 0 end,
    greatest(0, 1000 + rating_delta),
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
  values (
    p_player_id,
    greatest(0, 1000 + rating_delta),
    case p_outcome when 'win' then 1 else 0 end,
    case p_outcome when 'loss' then 1 else 0 end,
    p_completed_at
  )
  on conflict (player_id) do update
  set rating = greatest(0, public.rankings.rating + rating_delta),
      wins = public.rankings.wins + case p_outcome when 'win' then 1 else 0 end,
      losses = public.rankings.losses + case p_outcome when 'loss' then 1 else 0 end,
      updated_at = p_completed_at;
end;
$$;

revoke all on function public.submit_verified_online_match(text, uuid, uuid, text, text, integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.submit_verified_online_match(text, uuid, uuid, text, text, integer, timestamptz)
  to service_role;

-- Fill match_json on verified results recorded before this migration (NULL values only).
update public.match_history
set match_json = public.online_match_json(match_id, opponent_name, outcome, turns, completed_at)
where server_verified and mode = 'online' and match_json is null;

-- 8. Public online standings ---------------------------------------------------------------
--
-- Read with the caller's own permissions (security_invoker); both tables are public-read.

create or replace view public.online_standings
with (security_invoker = true) as
select
  p.username,
  s.online_matches as matches,
  s.wins,
  s.losses,
  s.draws,
  s.rating
from public.player_statistics s
join public.profiles p on p.id = s.player_id
where s.online_matches > 0;

revoke all on public.online_standings from public;
grant select on public.online_standings to anon, authenticated, service_role;

alter view public.leaderboards set (security_invoker = true);
