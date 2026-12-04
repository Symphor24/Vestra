import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Target } from "lucide-react";
import { getSpecials } from "@/lib/data";
import { SectionTabs } from "@/components/combos/section-tabs";
import { SpecialsBrowser } from "@/components/specials/specials-browser";
import { EmptyState } from "@/components/ui/bits";
import { ListSkeleton } from "@/components/ui/skeletons";

export const metadata: Metadata = { title: "Marchés spéciaux" };

export default function SpecialsPage() {
  return (
    <>
      <SectionTabs current="/specials" />
      <h1 className="text-[28px] font-semibold tracking-[-0.03em]">Marchés spéciaux</h1>
      <p className="mt-1 max-w-prose text-sm text-muted">
        Corners, cartons, hors-jeux, tirs cadrés et buteurs du lendemain, publiés vers 13 h UTC. Chaque sélection est notée sur 100 à partir des statistiques des derniers matchs des deux équipes ; les autres ne sont pas affichées.
      </p>
      <div className="mt-8">
        <Suspense fallback={<ListSkeleton rows={3} />}>
          <Content />
        </Suspense>
      </div>
      <p className="mt-10 max-w-prose text-xs leading-relaxed text-muted">
        Cartons : chaque carton jaune ou rouge compte pour 1, certains bookmakers comptent un rouge double. Buteur : un joueur qui ne joue pas rend la sélection annulée. Les cotes changent : vérifiez-les avant de parier.{" "}
        <Link href="/about#methodologie" className="underline underline-offset-2 hover:text-text">Lire la méthodologie</Link>
      </p>
    </>
  );
}

async function Content() {
  const { specials, now } = await getSpecials();
  if (specials.length === 0) {
    return (
      <EmptyState icon={Target} title="Aucune sélection pour l'instant.">
        Les sélections du prochain jour de matchs seront publiées vers 13 h UTC.
      </EmptyState>
    );
  }
  return <SpecialsBrowser specials={specials} now={now} />;
}
