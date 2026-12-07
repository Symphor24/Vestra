-- "Coups de poker": tickets of ~1 000 to ~20 000 whose legs can be special markets (corners, cards,
-- offsides, shots on target, scorers). Such a leg points at its special_selections row, which the
-- statistics settle; lines picked for poker only are stored there unpublished (not on the specials page).

alter table public.special_selections add column published boolean not null default true;

alter table public.ticket_selections
  add column special_selection_id bigint references public.special_selections (id) on delete cascade;
create index ticket_selections_special_idx on public.ticket_selections (special_selection_id) where special_selection_id is not null;

-- Same as before, published selections only.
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
  where s.published and s.generated_at >= p_now - interval '30 days';
$$;

-- Same as before, plus the line and player of special-market legs (for their label).
create or replace function public.ui_tickets(p_now timestamptz default now())
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id::text,
    'category', t.category,
    'totalOdds', t.total_odds,
    'probability', t.estimated_probability,
    'featured', t.featured,
    'status', t.status,
    'result', t.result,
    'matchDay', t.match_day,
    'generatedAt', t.generated_at,
    'methodologyVersion', t.methodology_version,
    'legs', coalesce((
      select jsonb_agg(jsonb_build_object(
        'matchId', s.match_id::text, 'market', s.market_key, 'outcome', s.selection_key, 'odds', s.odds_at_generation,
        'observedAt', s.observed_at, 'rationale', coalesce(s.rationale, ''), 'result', s.result,
        'kickoffAt', m.kickoff_at, 'footballDataId', m.football_data_id, 'matchStatus', m.status,
        'homeScore', m.home_score, 'awayScore', m.away_score,
        'home', jsonb_build_object('name', h.name, 'shortName', h.short_name),
        'away', jsonb_build_object('name', a.name, 'shortName', a.short_name),
        'line', sp.line, 'player', sp.player_name
      ) order by s.position)
      from public.ticket_selections s
      join public.matches m on m.id = s.match_id
      join public.teams h on h.id = m.home_team_id
      join public.teams a on a.id = m.away_team_id
      left join public.special_selections sp on sp.id = s.special_selection_id
      where s.ticket_id = t.id), '[]'::jsonb)
  ) order by t.match_day desc nulls last, t.category::numeric, t.generated_at desc), '[]'::jsonb)
  from public.tickets t
  where t.match_day is not null and t.generated_at >= p_now - interval '30 days';
$$;
