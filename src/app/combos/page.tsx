import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Layers, SlidersHorizontal } from "lucide-react";
import { ticketDay } from "@/lib/combos/display";
import { getTicketBoard } from "@/lib/data";
import { AutoRefresh } from "@/components/live/auto-refresh";
import { SectionTabs } from "@/components/combos/section-tabs";
import { TicketsBrowser } from "@/components/combos/tickets-browser";
import { btn, EmptyState } from "@/components/ui/bits";
import { ListSkeleton } from "@/components/ui/skeletons";

export const metadata: Metadata = { title: "Combinés" };

export default function CombosPage() {
  return (
    <>
      <SectionTabs current="/combos" />
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-semibold tracking-[-0.03em]">Combinés</h1>
          <p className="mt-1 max-w-prose text-sm text-muted">
            Les combinés de demain sont générés chaque jour vers 13 h UTC, par paliers de cote ~2, ~5 et ~10, avec 5 sélections au plus. À part : chaque lundi, des combinés de la semaine (~10 à ~2 000, 14 matchs au plus sur 7 jours), et chaque jour des coups de poker de ~1 000 à ~20 000 et des combinés de marchés spéciaux (corners, cartons, buteurs…) de ~2 à ~20 000. La probabilité affichée est celle du marché, si les matchs étaient indépendants.
          </p>
        </div>
        <Link href="/combos/builder" className={`${btn.base} ${btn.primary}`}>
          <SlidersHorizontal className="size-4" aria-hidden="true" /> Composer mon combiné
        </Link>
      </div>
      <Suspense fallback={<div className="mt-8"><ListSkeleton rows={3} /></div>}>
        <Content />
      </Suspense>
      <p className="mt-10 max-w-prose text-xs leading-relaxed text-muted">
        La cote totale est le produit des cotes, valable pour des événements indépendants. Les règles du bookmaker, les corrélations et les changements de cote peuvent modifier la cote réellement proposée.{" "}
        <Link href="/about#methodologie" className="underline underline-offset-2 hover:text-text">Lire la méthodologie</Link>
      </p>
    </>
  );
}

async function Content() {
  const { tickets, now } = await getTicketBoard();
  if (tickets.length === 0) {
    return (
      <div className="mt-8">
        <EmptyState icon={Layers} title="Aucun combiné pour l'instant.">
          Les combinés du prochain jour de matchs seront publiés vers 13 h UTC.
        </EmptyState>
      </div>
    );
  }
  const anyLive = tickets.some((t) => t.live.some((m) => m?.state === "live" || m?.state === "paused"));
  return (
    <>
      {anyLive && <AutoRefresh seconds={60} />}
      <TicketsBrowser tickets={tickets} now={now} day={ticketDay(tickets, now)} />
    </>
  );
}
