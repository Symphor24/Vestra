-- Special markets (corners, cards, offsides, shots on target, anytime goalscorer): our own history of
-- match statistics, and the day's scored single selections.

-- One row per side of a finished API-Football fixture. Null = the API had no figure (never a guessed 0).
create table public.fixture_team_stats (
  fixture_id bigint not null,
  team_af_id bigint not null,
  opponent_af_id bigint not null,
  league integer not null,
  kickoff_at timestamptz not null,
  is_home boolean not null,
  goals_for smallint,
  goals_against smallint,
  corners smallint,
  yellow smallint,
  red smallint,
  offsides smallint,
  shots_on_goal smallint,
  fouls smallint,
  primary key (fixture_id, team_af_id)
);
create index fixture_team_stats_team_idx on public.fixture_team_stats (team_af_id, kickoff_at desc);

create table public.fixture_player_stats (
  fixture_id bigint not null,
  player_af_id bigint not null,
  team_af_id bigint not null,
  name text not null,
  kickoff_at timestamptz not null,
  minutes smallint,
  substitute boolean not null default false,
  shots_on smallint,
  goals smallint,
  primary key (fixture_id, player_af_id)
);
create index fixture_player_stats_team_idx on public.fixture_player_stats (team_af_id, kickoff_at desc);

create table public.special_selections (
  id bigint generated always as identity primary key,
  match_id bigint not null references public.matches (id) on delete cascade,
  match_day date not null,
  market text not null check (market in ('corners', 'cards', 'offsides', 'shots_on_target', 'scorer')),
  -- Over/under markets: the line and 'over' | 'under'. Scorer: no line, pick 'yes' and the player.
  line numeric(4, 1),
  pick text not null check (pick in ('over', 'under', 'yes')),
  player_af_id bigint,
  player_name text,
  team_af_id bigint,
  odds numeric(8, 3) not null check (odds > 1),
  bookmaker text not null,
  confidence smallint not null check (confidence between 0 and 100),
  rationale text not null,
  result text check (result in ('won', 'lost', 'void')),
  settled_at timestamptz,
  generated_at timestamptz not null,
  check ((market = 'scorer') = (player_af_id is not null and line is null))
);
create unique index special_selections_once on public.special_selections (match_id, market, coalesce(player_af_id, 0), coalesce(line, 0), pick);
create index special_selections_day_idx on public.special_selections (match_day desc);

alter table public.fixture_team_stats enable row level security;
alter table public.fixture_player_stats enable row level security;
alter table public.special_selections enable row level security;
-- Defence in depth, as in the initial schema: statistics are for the scripts only.
revoke all on public.fixture_team_stats, public.fixture_player_stats, public.special_selections from anon, authenticated;
grant select on public.special_selections to anon, authenticated;
create policy "Special selections are public" on public.special_selections
  for select to anon, authenticated using (true);

-- Last 30 days of special selections with their match, for the UI.
create or replace function public.ui_specials(p_now timestamptz default now())
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id::text,
    'matchId', s.match_id::text,
    'matchDay', s.match_day,
    'market', s.market,
    'line', s.line,
    'pick', s.pick,
    'player', s.player_name,
    'odds', s.odds,
    'confidence', s.confidence,
    'rationale', s.rationale,
    'result', s.result,
    'generatedAt', s.generated_at,
    'kickoffAt', m.kickoff_at,
    'matchStatus', m.status,
    'competition', c.name,
    'home', h.name,
    'away', a.name
  ) order by s.match_day desc, m.kickoff_at, s.confidence desc), '[]'::jsonb)
  from public.special_selections s
  join public.matches m on m.id = s.match_id
  join public.competitions c on c.id = m.competition_id
  join public.teams h on h.id = m.home_team_id
  join public.teams a on a.id = m.away_team_id
  where s.generated_at >= p_now - interval '30 days';
$$;
grant execute on function public.ui_specials(timestamptz) to anon, authenticated;
