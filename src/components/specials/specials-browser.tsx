"use client";

import { useState } from "react";
import { Target } from "lucide-react";
import { SPECIAL_MIN_CONFIDENCE } from "@/lib/specials/confidence";
import { SPECIAL_MARKETS, specialLabel, type SpecialMarket, type SpecialSelection } from "@/lib/specials/markets";
import { fmtOdds } from "@/lib/formatting";
import { AddToSlip } from "@/components/odds/slip-buttons";
import { card, EmptyState } from "@/components/ui/bits";
import { Time } from "@/components/ui/time";

type Tab = "pending" | "won" | "lost";
const TABS: [Tab, string][] = [["pending", "En cours"], ["won", "Validés"], ["lost", "Perdus"]];
const EMPTY: Record<Tab, string> = { pending: "en cours", won: "validée", lost: "perdue" };
const MARKET_NAME = Object.fromEntries(SPECIAL_MARKETS) as Record<SpecialMarket, string>;

// Void selections sit with the lost ones, as for combos.
const tabOf = (s: SpecialSelection): Tab => (s.result === null ? "pending" : s.result === "won" ? "won" : "lost");
const RESULT: Record<"won" | "lost" | "void", [string, string]> = {
  won: ["Validé", "bg-accent text-accent-ink"],
  lost: ["Perdu", "bg-surface-2 text-danger"],
  void: ["Annulé", "bg-surface-2 text-muted"],
};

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

function SpecialCard({ s, now }: { s: SpecialSelection; now: string }) {
  const live = s.result === null && s.matchState === "live";
  const label = specialLabel(s.market, s.pick, s.line, s.player);
  // Only before kickoff: a price taken during the match would mean nothing.
  const open = s.result === null && s.matchState === "scheduled" && s.kickoffAt > now;
  return (
    <article className={`${card} p-4`}>
      <div className="flex items-center justify-between gap-3 text-xs text-muted">
        <span className="min-w-0 truncate">{s.competition} · <Time iso={s.kickoffAt} mode="short" /></span>
        <span className="shrink-0 rounded-full bg-surface-2 px-2 py-0.5 font-medium">{MARKET_NAME[s.market]}</span>
      </div>
      <p className="mt-1 text-sm text-muted">{s.home} – {s.away}</p>
      <div className="mt-3 flex items-start justify-between gap-4">
        <p className="font-semibold">{label}</p>
        <span className="flex shrink-0 items-center gap-2">
          <span className="text-lg font-semibold tabular-nums">{fmtOdds(s.odds)}</span>
          {open && (
            <AddToSlip
              compact
              leg={{ matchId: s.matchId, market: s.market, outcome: s.pick, odds: s.odds, observedAt: s.generatedAt, label, matchLabel: `${s.home} – ${s.away}` }}
            />
          )}
        </span>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2" aria-hidden="true">
          <div className="h-full rounded-full bg-accent" style={{ width: `${s.confidence}%` }} />
        </div>
        <span className="shrink-0 text-xs font-medium tabular-nums">Confiance {s.confidence}/100</span>
        {s.result ? (
          <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${RESULT[s.result][1]}`}>{RESULT[s.result][0]}</span>
        ) : (
          live && <span className="shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-medium">En direct</span>
        )}
      </div>
      <p className="mt-2 text-xs leading-relaxed text-muted">{s.rationale}</p>
    </article>
  );
}

export function SpecialsBrowser({ specials, now }: { specials: SpecialSelection[]; now: string }) {
  const [tab, setTab] = useState<Tab>(specials.some((s) => tabOf(s) === "pending") ? "pending" : "won");
  const [market, setMarket] = useState<SpecialMarket | null>(null);
  const inTab = specials.filter((s) => tabOf(s) === tab);
  const shown = market === null ? inTab : inTab.filter((s) => s.market === market);

  return (
    <>
      <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Statut des sélections">
        {TABS.map(([k, label]) => (
          <Chip key={k} on={tab === k} onClick={() => setTab(k)}>
            {label} ({specials.filter((s) => tabOf(s) === k).length})
          </Chip>
        ))}
      </div>
      <div className="mt-2 flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Type de marché">
        <Chip on={market === null} onClick={() => setMarket(null)}>Tous</Chip>
        {SPECIAL_MARKETS.map(([k, label]) => (
          <Chip key={k} on={market === k} onClick={() => setMarket(k)}>
            {label}
          </Chip>
        ))}
      </div>
      {shown.length === 0 ? (
        <div className="mt-6">
          <EmptyState icon={Target} title={`Aucune sélection ${EMPTY[tab]}${market ? ` en ${MARKET_NAME[market].toLowerCase()}` : ""}.`}>
            Seules les sélections à {SPECIAL_MIN_CONFIDENCE}/100 de confiance ou plus sont publiées : certains jours, un marché n’en a aucune.
          </EmptyState>
        </div>
      ) : (
        <div className="mt-6 grid gap-2 md:grid-cols-2">
          {shown.map((s) => (
            <SpecialCard key={s.id} s={s} now={now} />
          ))}
        </div>
      )}
    </>
  );
}
