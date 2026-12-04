import Link from "next/link";

const SECTIONS = [
  { href: "/combos", label: "Combinés" },
  { href: "/specials", label: "Marchés spéciaux" },
] as const;

/** Switch between the two kinds of daily picks; both pages live under the "Combinés" tab of the nav. */
export function SectionTabs({ current }: { current: (typeof SECTIONS)[number]["href"] }) {
  return (
    <nav aria-label="Type de sélections" className="mb-6 inline-flex rounded-full border border-line bg-surface p-1">
      {SECTIONS.map(({ href, label }) => (
        <Link
          key={href}
          href={href}
          aria-current={href === current ? "page" : undefined}
          className={`flex min-h-9 items-center rounded-full px-4 text-sm font-medium transition-colors duration-150 ${
            href === current ? "bg-text text-bg" : "text-muted hover:text-text"
          }`}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
