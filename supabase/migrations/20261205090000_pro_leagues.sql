-- API-Football Pro: more leagues, created and settled by API-Football alone; data for the confidence score.

-- Allowed competitions are the ones with an af_league_id (no national cups, no friendlies).
alter table public.competitions add column af_league_id integer unique;
update public.competitions c set af_league_id = v.af
from (values ('soccer_epl', 39), ('soccer_spain_la_liga', 140), ('soccer_italy_serie_a', 135),
             ('soccer_germany_bundesliga', 78), ('soccer_france_ligue_one', 61)) as v(ext, af)
where c.external_id = v.ext;

-- `af:<id>`: no The Odds API sport key, so ingest-odds skips them and API-Football creates their matches.
insert into public.competitions (external_id, af_league_id, name, country) values
  ('af:88', 88, 'Eredivisie', 'Pays-Bas'),
  ('af:94', 94, 'Liga Portugal', 'Portugal'),
  ('af:144', 144, 'Jupiler Pro League', 'Belgique'),
  ('af:179', 179, 'Premiership', 'Écosse'),
  ('af:207', 207, 'Super League', 'Suisse'),
  ('af:218', 218, 'Bundesliga', 'Autriche'),
  ('af:119', 119, 'Superliga', 'Danemark'),
  ('af:103', 103, 'Eliteserien', 'Norvège'),
  ('af:2', 2, 'Ligue des champions', 'Europe'),
  ('af:3', 3, 'Ligue Europa', 'Europe'),
  ('af:848', 848, 'Ligue Conférence', 'Europe')
on conflict (external_id) do nothing;

alter table public.teams add column af_id bigint unique;
-- API-Football season of the match (start year; Norway plays calendar years): needed for standings.
alter table public.matches add column af_season smallint;

-- Daily cache of API-Football answers (standings, European calendar): reruns cost nothing.
create table public.af_cache (
  key text primary key,
  fetched_on date not null,
  payload jsonb not null
);
alter table public.af_cache enable row level security; -- no policy: scripts only
revoke all on public.af_cache from anon, authenticated;
