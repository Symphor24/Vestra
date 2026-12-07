# Pipeline des cotes et sauvegardes

Trois fois par jour, le workflow `pipeline.yml` enchaîne cinq scripts :

| Étape | Script | Écrit dans |
|---|---|---|
| 1. Résultats | `scripts/ingest-results.ts` | `matches` (statut, score), `teams` (ids, noms courts) |
| 2. Cotes 1N2 | `scripts/ingest-odds.ts` | `teams`, `matches`, `odds_snapshots` |
| 3. Marchés | `scripts/ingest-markets.ts` | `matches` (`api_football_id`, `markets_bookmaker`), `odds_snapshots` |
| 4. Analyse | `scripts/analyze-matches.ts` | `matches_analysis` |
| 5. Combinés | `scripts/generate-combos.ts` | `tickets`, `ticket_selections` |

L'étape 1 est sautée si `FOOTBALL_DATA_API_KEY` n'est pas défini. Chaque étape tourne même si la précédente a échoué. Chaque étape est journalisée dans `sync_runs`.

## Ce que fait une synchro (`scripts/ingest-odds.ts`)

1. Ouvre une ligne dans `sync_runs` (statut `running`).
2. **Contrôle du quota** : additionne les crédits consommés ce mois-ci (`sync_runs`). Si la synchro ferait dépasser `ODDS_API_MONTHLY_CREDIT_CAP` (470 par défaut), elle s'arrête **avant tout appel**.
3. Pour chaque compétition active : un appel `GET /v4/sports/{clé}/odds?regions=eu&markets=h2h`, soit 1 crédit. La synchro s'arrête aussi si le fournisseur annonce 0 crédit restant (en-tête `x-requests-remaining`).
4. **Validation** (Zod) : une réponse au format inattendu est rejetée, pas enregistrée. Un marché est écarté s'il est incomplet (pas exactement 3 issues), s'il a une cote ≤ 1 ou un horodatage dans le futur.
5. **Normalisation** : équipes reconnues par leur nom The Odds API ; issues `home`, `draw` ou `away`. Les matchs déjà commencés sont ignorés, car aucune source fiable n'existe pour le direct.
6. **Enregistrement** : une ligne par prix dans `odds_snapshots`. `matches.reference_seen_at` note la dernière synchro où le bookmaker de référence proposait encore le marché : un prix inchangé mais confirmé reste « frais ». Un prix déjà connu (même bookmaker, même `last_update`) n'est pas réinséré. Un report du coup d'envoi est suivi. Le bookmaker de référence est choisi une fois pour toutes (Pinnacle de préférence, puis Betfair, Unibet, William Hill, sinon le premier par ordre alphabétique).
7. Nettoyage `prune_old_data()`, puis clôture du `sync_run` : statut, crédits consommés et restants, nombre de prix enregistrés, erreurs.

Une compétition en erreur n'empêche pas les autres d'être traitées, mais la synchro est marquée `error` et le script sort en code 1. GitHub signale alors l'échec par e-mail.

**Appels réseau** : délai de 15 s, 3 tentatives maximum avec backoff exponentiel, uniquement sur les erreurs passagères (408, 429, 5xx, réseau). Une erreur 401 ou 422 n'est jamais retentée, car chaque appel coûte du quota. La clé API n'apparaît jamais dans les messages d'erreur.

## Résultats (`scripts/ingest-results.ts`, football-data.org)

Pour les matchs commencés depuis 2 h à 7 jours et toujours « à venir », le script fait un appel par ligue, au plus 5 par synchro. L'offre gratuite autorise 10 appels par minute.

**Rapprocher les deux fournisseurs** : les noms diffèrent (« Inter Milan » contre « FC Internazionale Milano »). Le script cherche donc la rencontre, pas l'équipe. Il retient :
1. un coup d'envoi à ±15 min avec au moins une équipe reconnue du bon côté ;
2. sinon, les deux équipes reconnues dans une fenêtre de 36 h ;
3. sinon, une seule candidate dans cette fenêtre (cas des reports).

En cas d'ambiguïté, le match est **signalé, jamais deviné** (`unmatched` dans la sortie). Chaque rapprochement enregistre l'identifiant football-data des deux équipes, ce qui rend les suivants exacts, et leur nom court (« Wolves »).

**Statuts** : `FINISHED` donne le score final. `POSTPONED` ou `CANCELLED` retire le match du programme. Un match reporté revient automatiquement quand The Odds API annonce une nouvelle date. Entre le coup d'envoi et le résultat, le match n'est pas affiché, faute de source fiable pour le direct.

## Marchés (`scripts/ingest-markets.ts`, API-Football)

Les combinés multi-marchés ont besoin de Double chance, Plus/Moins 1,5 / 2,5 / 3,5 buts et Les deux équipes marquent, que The Odds API n'offre pas dans notre forfait. Ils viennent d'API-Football (`API_FOOTBALL_KEY`, forfait **Pro**), pour les matchs de **demain** seulement.

- **Compétitions** : celles qui ont un `competitions.af_league_id`. Les 5 grands championnats gardent leurs matchs créés par The Odds API ; les autres (`external_id` = `af:<id>` : Eredivisie, Liga Portugal, Belgique, Écosse, Suisse, Autriche, Danemark, Norvège, Ligue des champions, Ligue Europa, Ligue Conférence) sont **créés** par ce script, et leurs scores enregistrés par `ingest-results.ts` (`fixtures?ids`, 20 matchs par appel). Coupes nationales et amicaux ne sont jamais listés.
- **Entonnoir** : étape 1 ici (1 appel `fixtures?date` + 1 appel de cotes par ligue). Les étapes 2 et 3 ont lieu à la génération des combinés (`scripts/lib/enrich.ts`) : classements en cache du jour, puis blessés et confrontations directes pour les matchs qui peuvent encore être retenus. Chaque sélection reçoit un score de confiance 0–100 (`src/lib/combos/confidence.ts`). Les combinés (~2, ~5, ~10 ; 5 sélections au plus ; une sélection dans 2 combinés au plus) n'utilisent que des sélections à 75 ou plus : un palier inatteignable ce jour-là n'est pas proposé. Jusqu'au 7 décembre 2026, les paliers ~500 à ~20 000 abaissaient le seuil par crans de 5 (confiance minimale affichée sur ces anciens tickets). Tous les matchs du jour sont examinés (60 au plus). `generate-combos.ts --day=AAAA-MM-JJ` rattrape un jour donné et n'ajoute que les paliers manquants.

- **Fréquence** : le script agit à chaque lancement, sans fenêtre horaire, car GitHub démarre souvent les crons avec plusieurs heures de retard (ou les saute). Seul le budget limite le nombre d'appels.
- **Budget** : 6 000 requêtes par jour (sur 7 500) partagées par `ingest-markets`, `generate-combos` et `ingest-results`, comptées dans `sync_runs.credits_used`. Chaque script s'arrête avant tout appel qui dépasserait le reste. Usage normal : 200 à 300 par jour, plus environ 250 la première fois (historique de la saison pour les marchés spéciaux, 400 au plus par lancement).
- **Rattachement** : chaque match de la base est lié à une rencontre API-Football (`matches.api_football_id`) par ligue, coup d'envoi et équipes. En cas d'ambiguïté, le match est signalé, jamais deviné.
- **Bookmaker de référence** : choisi une fois par match (`matches.markets_bookmaker`) et conservé ensuite, pour que les mouvements restent comparables. Bet365 s'il propose tous les marchés, sinon le bookmaker qui en couvre le plus (ordre alphabétique en cas d'égalité). Dans `odds_snapshots`, ces bookmakers sont préfixés `af:` (par exemple `af:bet365`) pour ne jamais se mélanger à ceux de The Odds API.

## Marchés spéciaux (`scripts/lib/specials.ts`, `scripts/lib/fixture-stats.ts`)

Corners, cartons, hors-jeux, tirs cadrés et buteurs. `ingest-results.ts` stocke les statistiques de chaque match terminé des compétitions autorisées (`fixture_team_stats`, `fixture_player_stats` ; un chiffre absent reste `null`). `generate-combos.ts` publie ensuite, une fois par jour dès 13 h UTC, les sélections de demain notées à 75/100 ou plus (`special_selections`, score dans `src/lib/specials/confidence.ts`) ; `ingest-results.ts` les règle.

Couverture constatée le 2026-12-04 : corners partout (5 à 6 bookmakers), cartons presque partout, tirs cadrés et buteurs par Bet365 seulement et surtout sur les grands championnats, hors-jeux sur peu de matchs. Un marché sans cote ou sans historique suffisant ne produit rien.

## Analyse (`scripts/analyze-matches.ts`)

Pour chaque issue des matchs à venir, une ligne dans `matches_analysis` (mise à jour, jamais dupliquée) : première cote observée, cote actuelle, variation, probabilité implicite brute et sans marge, cote médiane de tous les bookmakers, nombre de bookmakers. Chaque ligne reçoit un statut de qualité :

| Statut | Signification |
|---|---|
| `ok` | au moins 2 observations, prix confirmé il y a moins de 12 h, proche du marché |
| `insufficient_history` | une seule observation : variation non mesurable |
| `stale` | prix non confirmé depuis plus de 12 h |
| `divergent` | écart de plus de 8 % avec la cote médiane des bookmakers |
| `invalid` | aucun prix valide |

`opening_odds`, `model_probability` et `confidence_score` restent vides : il n'existe ni cote d'ouverture ni modèle validé.

## Combinés (`scripts/generate-combos.ts`)

Le générateur est celui de l'interface (`src/lib/combos/generate.ts`), appliqué aux données de la base.
- **Une journée à la fois, figée** : les combinés de demain sont générés à partir de 13:00 UTC la veille (au premier lancement qui trouve des cotes), une seule fois par jour. Une fois insérés, ils ne changent plus (`tickets.match_day`).
- **Un combiné par palier de cote** (5, 10, ... : `tickets.category`), unique par jour et par palier. Un combiné est « à la une » (`featured`) pour les deux meilleurs de la journée (et le troisième s'il est proche).
- **Sélections admissibles** : marchés de `ingest-markets` (Double chance, Plus/Moins, Les deux équipes marquent) sur le bookmaker de référence du match, une seule sélection par match.
- **Corrélation** : deux matchs de la même équipe ne sont jamais combinés. Les autres corrélations ne sont pas évaluées, et l'interface le dit.
- **Règlement** : `ingest-results.ts` rattache à l'avance les matchs à venir (48 h) à leur identifiant football-data, puis règle chaque sélection (`ticket_selections.result`) et chaque ticket (`tickets.result`, `settled_at`) : `won`, `lost` ou `void`.
- `estimated_probability` : produit des probabilités du marché sans marge, présenté « si les matchs étaient indépendants » (vide en cas de conflit).

## Lancer à la main

```bash
cp .env.example .env.local   # remplir DATABASE_URL, ODDS_API_KEY, FOOTBALL_DATA_API_KEY et API_FOOTBALL_KEY
npm run ingest               # coûte environ 5 crédits
npm run analyze
npm run combos
npm run results              # nécessite FOOTBALL_DATA_API_KEY
npm run markets              # nécessite API_FOOTBALL_KEY ; coûte 1 requête + 1 par match de demain
npm run pipeline             # les cinq à la suite
```

## Mettre en place sur GitHub

1. Pousser le dépôt sur GitHub. Les tâches planifiées ne tournent que sur la branche par défaut.
2. *Settings > Secrets and variables > Actions > Secrets* :

   | Secret | Valeur |
   |---|---|
   | `DATABASE_URL` | Supabase > Connect > **Session pooler** (pas « Direct connection », qui n'est accessible qu'en IPv6, alors que GitHub n'a pas d'IPv6) |
   | `ODDS_API_KEY` | clé The Odds API |
   | `FOOTBALL_DATA_API_KEY` | clé football-data.org (gratuite, sur inscription) |
   | `API_FOOTBALL_KEY` | clé API-Football (marchés des combinés) |
   | `BACKUP_PASSPHRASE` | phrase longue et aléatoire, **à conserver ailleurs** : sans elle, les sauvegardes sont illisibles |

3. Optionnel, dans l'onglet *Variables* : `ODDS_API_MONTHLY_CREDIT_CAP` pour changer le plafond.
4. *Actions > Odds pipeline > Run workflow* pour un premier essai, puis vérifier `select * from sync_runs order by id desc` dans Supabase.

**Calendrier** : 07:15, 13:15 et 18:15 UTC, avant les matchs de l'après-midi et du soir. Cela fait 3 × 5 = 15 crédits par jour, et au plus 465 sur un mois de 31 jours. Chaque lancement manuel consomme environ 5 crédits de plus : au-delà du plafond, les dernières synchros du mois sont refusées.

**À savoir** : sur un dépôt public, GitHub désactive les tâches planifiées après 60 jours sans commit. Il les réactive en un clic, et un e-mail prévient avant. Sur un dépôt privé, l'offre gratuite donne 2000 minutes par mois ; une synchro en prend environ 1.

## Sauvegardes (`.github/workflows/backup.yml`)

Chaque lundi à 03:30 UTC : `pg_dump` du schéma `public`, chiffré en AES-256 avec `BACKUP_PASSPHRASE`, puis stocké comme artefact GitHub pendant 90 jours. On garde ainsi environ 13 sauvegardes glissantes.

Pour restaurer :

```bash
gpg --decrypt vestra-AAAA-MM-JJ.dump.gpg > vestra.dump
pg_restore --clean --if-exists --no-owner --no-privileges -d "$DATABASE_URL" vestra.dump
```

**Limites** :
- les comptes (`auth.users`) ne sont pas sauvegardés, donc les favoris ne se restaurent que si les comptes existent encore ;
- si Supabase passe un jour à PostgreSQL 18, il faudra installer `postgresql-client-18` dans le workflow.
