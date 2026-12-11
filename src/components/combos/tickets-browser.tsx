"use client";

import { useState } from "react";
import { Layers } from "lucide-react";
import type { DisplayTicket } from "@/lib/data";
import { ageHours, STALE_AFTER_HOURS } from "@/lib/odds/calc";
import { tierLabel } from "@/lib/formatting";
import { TIERS, type Tier } from "@/lib/combos/tiers";
import { familyOf, type TicketFamily } from "@/lib/combos/display";
import { EmptyState, SectionTitle } from "@/components/ui/bits";
import { TicketCard } from "./ticket-card";

type Tab = "pending" | "won" | "lost";
const TABS: [Tab, string][] = [["pending", "En cours"], ["won", "Validés"], ["lost", "Perdus"]];
const EMPTY: Record<Tab, string> = { pending: "en cours", won: "validé", lost: "perdu" };
const FAMILIES: [TicketFamily, string][] = [["day", "Combinés"], ["week", "De la semaine"], ["poker", "Coups de poker"], ["special", "Marchés spéciaux"]];

// Annulé tickets sit with the lost ones.
const tabOf = (t: DisplayTicket): Tab => (t.status === "pending" ? "pending" : t.status === "won" ? "won" : "lost");
const newestFirst = (a: DisplayTicket, b: DisplayTicket) => (b.matchDay ?? "").localeCompare(a.matchDay ?? "") || a.tier - b.tier;

// matchDay is a UTC date: formatted in UTC so server and browser agree.
const dayLabel = (d: string | null, today: string, week: boolean) =>
  week && d ? `Semaine du ${new Date(`${d}T12:00:00Z`).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).replace(/ 1 /, " 1er ")}`
  : d === null ? "Sans date" : d === today ? "Aujourd’hui" : new Date(`${d}T12:00:00Z`).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).replace(/ 1 /, " 1er ");

function Chip({ on, children, onClick }: { on: boolean; children: React.ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`min-h-10 shrink-0 rounded-full border px-4 text-sm font-medium transition-colors duration-150 ${
        on ? "border-transparent bg-text text-bg" : "border-line bg-surface text-muted hover:text-text"
      }`}
    >
      {children}
    </button>
  );
}

/** `day` is the day whose featured tickets start open at the top of the list. */
export function TicketsBrowser({ tickets: all, now, day }: { tickets: DisplayTicket[]; now: string; day: string }) {
  const [family, setFamily] = useState<TicketFamily>("day");
  const tickets = all.filter((t) => familyOf(t) === family);
  const count = (f: TicketFamily) => all.filter((t) => familyOf(t) === f).length;
  const families = FAMILIES.filter(([f]) => f === "day" || count(f) > 0);
  const firstTab = (f: TicketFamily): Tab => (all.some((t) => familyOf(t) === f && tabOf(t) === "pending") ? "pending" : "won");
  const [tab, setTab] = useState<Tab>(firstTab("day"));
  const [tier, setTier] = useState<Tier | null>(null);
  const nowD = new Date(now);

  const inTab = tickets.filter((t) => tabOf(t) === tab).sort(newestFirst);
  const days = [...new Set(inTab.map((t) => t.matchDay))];
  // One day is a handful of rows already sorted by tier: the filter only helps across several days.
  const tiers = days.length > 1 ? TIERS.filter((t) => inTab.some((x) => x.tier === t)) : [];
  const shown = tier === null ? inTab : inTab.filter((t) => t.tier === tier);

  return (
    <>
      {families.length > 1 && (
        <div className="mt-8 flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Type de combinés">
          {families.map(([f, label]) => (
            <Chip
              key={f}
              on={family === f}
              onClick={() => {
                setFamily(f);
                setTier(null);
                setTab(firstTab(f));
              }}
            >
              {label} ({count(f)})
            </Chip>
          ))}
        </div>
      )}
      {family === "week" && (
        <p className="mt-3 rounded-card border border-line bg-surface p-4 text-sm leading-relaxed text-muted">
          <strong className="text-text">Combinés de la semaine</strong> : générés le lundi pour les 7 jours suivants, de ~10 à ~2 000, 14 matchs au plus,
          une seule fois chaque équipe, uniquement des sélections notées 75/100 ou plus.
          Le résultat n’est connu qu’au dernier match.
        </p>
      )}
      {family === "poker" && (
        <p className="mt-3 rounded-card border border-line bg-surface p-4 text-sm leading-relaxed text-muted">
          <strong className="text-text">Coups de poker</strong> : très grosses cotes (~1 000 à ~20 000), autant de matchs qu’il en faut (un seul pari par match), toutes à 4,00 ou moins, choisies pour
          maximiser la chance de passer. Toutes les sélections sont notées 75/100 ou plus ; corners, cartons, hors-jeu, tirs cadrés et buteurs n’y entrent en plus que si les derniers matchs des
          équipes (ou du joueur) leur ont donné raison plus souvent que la cote ne le dit. Une quinzaine de matchs ou plus à passer : bien moins d’1 chance sur 1 000 (la probabilité de chaque coupon est affichée). À jouer petit, pour le cas où.
        </p>
      )}
      {family === "special" && (
        <p className="mt-3 rounded-card border border-line bg-surface p-4 text-sm leading-relaxed text-muted">
          <strong className="text-text">Combinés spéciaux</strong> : uniquement des corners, cartons, hors-jeu, tirs cadrés et buteurs, ceux publiés sur la page
          marchés spéciaux (notés 75/100 ou plus), sauf celles cotées sous 1,20 (quasi certaines). Tous les paliers de ~2 à ~20 000, autant de matchs qu’il en faut (un seul pari par match). Les statistiques du
          match les règlent, quelques heures après la fin.
        </p>
      )}
      <div className={`${families.length > 1 ? "mt-4" : "mt-8"} flex gap-2 overflow-x-auto pb-1`} role="group" aria-label="Statut des combinés">
        {TABS.map(([k, label]) => (
          <Chip
            key={k}
            on={tab === k}
            onClick={() => {
              setTab(k);
              setTier(null);
            }}
          >
            {label} ({tickets.filter((t) => tabOf(t) === k).length})
          </Chip>
        ))}
      </div>
      {tiers.length > 1 && (
        <div className="mt-2 flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Palier de cote">
          <Chip on={tier === null} onClick={() => setTier(null)}>Tous</Chip>
          {tiers.map((t) => (
            <Chip key={t} on={tier === t} onClick={() => setTier(t)}>
              {tierLabel(t)}
            </Chip>
          ))}
        </div>
      )}

      {shown.length === 0 ? (
        <div className="mt-6">
          <EmptyState icon={Layers} title={`Aucun combiné ${EMPTY[tab]} pour l'instant.`} />
        </div>
      ) : (
        days.map((d) => {
          const list = shown.filter((t) => t.matchDay === d);
          return (
            list.length > 0 && (
              <section key={d} className="mt-8">
                <SectionTitle>
                  <span className="inline-block first-letter:uppercase">{dayLabel(d, now.slice(0, 10), family === "week")}</span>
                </SectionTitle>
                <div className="space-y-2">
                  {list.map((t) => (
                    <TicketCard
                      key={t.id}
                      ticket={t}
                      stale={ageHours(t.generatedAt, nowD) > STALE_AFTER_HOURS}
                      now={now}
                      collapsible
                      startExpanded={tab === "pending" && t.featured && t.matchDay === day}
                    />
                  ))}
                </div>
              </section>
            )
          );
        })
      )}
    </>
  );
}
