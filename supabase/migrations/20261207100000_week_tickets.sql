-- "Combinés de la semaine": tickets whose matches span the next 7 days, stored under the day they start.
-- `kind` keeps them apart from that day's own tickets of the same tier.

alter table public.tickets add column kind text not null default 'day' check (kind in ('day', 'week'));

drop index public.tickets_day_tier_uniq;
create unique index tickets_day_tier_uniq on public.tickets (match_day, category, kind) where match_day is not null;

-- Same as before, plus the kind.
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
    'kind', t.kind,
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
