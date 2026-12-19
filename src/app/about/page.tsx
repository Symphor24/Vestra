import type { Metadata } from "next";
import { METHODOLOGY_VERSION, RULES } from "@/lib/combos/generate";
import { STALE_AFTER_HOURS } from "@/lib/odds/calc";
import { DATA_SOURCE } from "@/lib/data";

export const metadata: Metadata = { title: "Sources et méthodologie" };

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-6 border-t border-line pt-6">
      <h2 className="mb-3 text-lg font-semibold tracking-tight">{title}</h2>
      <div className="space-y-3 text-[15px] leading-relaxed text-muted [&_strong]:font-semibold [&_strong]:text-text">{children}</div>
    </section>
  );
}

export default function AboutPage() {
  return (
    <article className="max-w-2xl space-y-8">
      <header>
        <h1 className="text-[28px] font-semibold tracking-[-0.03em]">Sources et méthodologie</h1>
        <p className="mt-1 text-sm text-muted">Ce que Vestra mesure, comment, et ce qu&apos;il ne peut pas dire.</p>
      </header>

      <Section id="sources" title="Sources des données">
        {DATA_SOURCE === "demo" && (
          <p><strong>Cette version est une démonstration : tous les matchs et toutes les cotes sont fictifs.</strong></p>
        )}
        <p>Les cotes 1N2 proviennent de The Odds API (bookmakers européens), interrogée environ trois fois par jour. Les autres marchés (Double chance, Plus/Moins 1,5, 2,5 et 3,5 buts, Les deux équipes marquent) proviennent d&apos;API-Football, pour les matchs de demain, avec deux observations par jour. Les cotes ne sont donc <strong>pas en temps réel</strong>.</p>
        <p>Le calendrier et les résultats proviennent de football-data.org, les scores de la page Direct d&apos;API-Football. En direct, ils sont actualisés environ chaque minute, avec un léger différé possible : la minute de jeu affichée peut avoir une à deux minutes de retard.</p>
        <p>L&apos;offre gratuite de The Odds API ne fournit pas l&apos;historique des cotes. Vestra enregistre donc ses propres observations depuis son lancement : la première valeur affichée est <strong>la première observation Vestra, pas la cote d&apos;ouverture</strong> du marché.</p>
      </Section>

      <Section id="methodologie" title={`Méthodologie (version ${METHODOLOGY_VERSION})`}>
        <p><strong>Variation</strong> : ((cote actuelle − première observation) / première observation) × 100, calculée uniquement entre deux observations du même match, de la même issue et du même bookmaker.</p>
        <p><strong>Probabilité implicite</strong> : 1 / cote. Elle inclut la marge du bookmaker. La version « sans marge » divise chaque 1/cote par leur somme sur le marché complet (méthode proportionnelle). C&apos;est une lecture du marché, pas la probabilité réelle de l&apos;événement.</p>
        <p><strong>Sélections retenues</strong> : baisse d&apos;au moins {RULES.minDropPct} %, au moins {RULES.minObservations} observations, prix confirmé il y a moins de {STALE_AFTER_HOURS} h, baisse d&apos;au plus {RULES.maxDropPct} % (au-delà, erreur de données probable), écart d&apos;au plus {RULES.maxConsensusDeviationPct} % avec la cote médiane de tous les bookmakers, coup d&apos;envoi dans plus de {RULES.minMinutesBeforeKickoff} minutes, une seule issue par match. Ce seuil est un filtre descriptif, pas une preuve de valeur.</p>
        <p><strong>Combinés</strong> : les cotes viennent d&apos;API-Football, sur les marchés 1N2, double chance, les deux équipes marquent et plus/moins de buts. Les combinés de la journée suivante sont générés la veille, vers 13 h UTC, puis figés : ils ne changent plus ensuite. Il y en a un par palier de cote, ~2, ~5 et ~10, avec une cote totale comprise à ±15 % du palier, <strong>5 sélections au plus</strong>, toutes notées 75/100 ou plus, et une même sélection n&apos;apparaît pas dans plus de deux combinés : un seul match raté ne fait pas tomber toute la journée. Un palier reste vide plutôt que d&apos;être complété avec des sélections moins sûres, et deux matchs d&apos;une même équipe ne sont jamais associés. Dans sa recherche, toute sélection cotée au-dessus de 2,20 voit son poids réduit en proportion (une cote de 9,50 compte pour moins d&apos;un quart de sa probabilité). Jusqu&apos;au 7 décembre 2026, les paliers allaient jusqu&apos;à ~20 000 avec 15 sélections au plus : aucun combiné de 6 sélections ou plus n&apos;est jamais passé. <strong>Coups de poker</strong> (~1 000, ~5 000, ~20 000) : autant de matchs qu&apos;il en faut (une sélection par match, sans plafond depuis le 11 décembre 2026), chacune à 4,00 ou moins, choisies pour maximiser la chance de passer à cote donnée, ce qui favorise les marchés à faible marge. Ils mêlent des sélections classiques notées 75/100 ou plus (rien au-delà de 4,00 : les outsiders gagnent encore moins souvent que leur cote ne le dit) et des corners, cartons, hors-jeu, tirs cadrés ou buteurs, notés eux aussi 75/100 ou plus et retenus seulement quand les derniers matchs des équipes ou du joueur ont dépassé la ligne plus souvent que la cote ne l&apos;annonce. Les sélections notées 75/100 ou plus étant cotées autour de 1,50 à 2,00, un ~1 000 en demande une quinzaine : bien moins d&apos;1 chance sur 1 000 de passer. <strong>Combinés de la semaine</strong> (~10, ~50, ~100, ~500, ~2 000), générés le lundi : matchs des 7 jours suivants, 14 au plus, une seule fois chaque équipe sur la semaine. Mêmes sélections que les combinés du jour (75/100 ou plus), à tous les paliers : ~500 et ~2 000 ne sont proposés que si ces sélections suffisent à les atteindre. Un combiné est réglé dès qu&apos;une jambe est perdue, sans attendre la fin des autres matchs. La probabilité de chaque sélection mêle celle du marché (75 %) et celle d&apos;un modèle statistique (25 %) quand les deux équipes ont joué au moins 4 matchs de championnat : un modèle de Poisson qui estime les buts attendus de chaque équipe d&apos;après son attaque et la défense adverse cette saison (résultats football-data.org). La probabilité du combiné suppose <strong>des matchs indépendants</strong>. Quelle que soit la méthode, un combiné à ~5 000 a une probabilité de l&apos;ordre de 1 sur 5 000 ou moins : la marge du bookmaker s&apos;ajoute à chaque sélection.</p>
        <p><strong>Limites</strong> : une baisse de cote peut refléter une information nouvelle, un ajustement du bookmaker, une faible liquidité ou un changement de marge. Seule la corrélation « même équipe » est détectée ; les autres (même journée, enjeux liés) ne sont pas évaluées. Le modèle statistique n&apos;est pas encore validé sur un historique suffisant, d&apos;où son poids limité ; aucun score de confiance n&apos;est publié. Possession, tirs, corners, cartons et xG réels ne sont pas disponibles avec les offres gratuites utilisées.</p>
        <p><strong>Historique de performance</strong> : aucun taux de réussite n&apos;est affiché. Il le sera seulement avec un historique complet, la taille de l&apos;échantillon et la période étudiée.</p>
      </Section>

      <Section id="confidentialite" title="Confidentialité">
        <p>Vestra fonctionne sans compte. Vos favoris, votre ticket et vos préférences sont stockés dans le stockage local de votre navigateur et ne quittent pas votre appareil. Vous pouvez les effacer depuis la page Profil.</p>
        <p>Aucun cookie publicitaire ni outil de suivi tiers n&apos;est utilisé.</p>
      </Section>

      <Section id="jeu-responsable" title="Jeu responsable">
        <p><strong>Les jeux d&apos;argent sont interdits aux mineurs.</strong> Parier comporte des risques : endettement, isolement, dépendance.</p>
        <p>Vestra est un outil d&apos;analyse. Il ne prend pas de paris et ne garantit aucun résultat ni aucun gain. Ne misez que ce que vous pouvez vous permettre de perdre.</p>
        <p>Besoin d&apos;aide ? Joueurs Info Service : <strong>09 74 75 13 13</strong> (appel non surtaxé), ou joueurs-info-service.fr.</p>
      </Section>
    </article>
  );
}
