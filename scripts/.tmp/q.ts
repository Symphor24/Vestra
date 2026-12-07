import postgres from "postgres";
const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
console.log(await sql`select (kickoff_at at time zone 'UTC')::date::text d, count(*)::int matchs, count(markets_bookmaker)::int avec_cotes
  from matches where status='scheduled' and kickoff_at > now() group by 1 order by 1 limit 15`);
console.log(await sql`select match_day::text, category, total_odds::float, (select count(*) from ticket_selections s where s.ticket_id=t.id)::int legs from tickets t where match_day >= '2026-12-05' order by 1, category::numeric`);
await sql.end();
