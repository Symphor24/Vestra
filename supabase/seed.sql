-- Launch scope: 5 leagues priced by The Odds API (sport key) and API-Football (af_league_id).
-- The other API-Football competitions are created by migration 20261205090000_pro_leagues.
insert into public.competitions (external_id, football_data_code, af_league_id, name, country) values
  ('soccer_epl', 'PL', 39, 'Premier League', 'Angleterre'),
  ('soccer_spain_la_liga', 'PD', 140, 'LaLiga', 'Espagne'),
  ('soccer_italy_serie_a', 'SA', 135, 'Serie A', 'Italie'),
  ('soccer_germany_bundesliga', 'BL1', 78, 'Bundesliga', 'Allemagne'),
  ('soccer_france_ligue_one', 'FL1', 61, 'Ligue 1', 'France')
on conflict (external_id) do nothing;
