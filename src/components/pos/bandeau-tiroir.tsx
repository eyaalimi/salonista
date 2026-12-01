"use client";

import Link from "next/link";
import { LogOut, Lock, Wallet } from "lucide-react";
import { addMoney, formatDT, toMillimes } from "@/lib/money";
import { alerteCaisseFermee } from "@/lib/caisse-ouverte";
import type { ResumeTiroir, SessionTiroir } from "@/components/pos/drawer-state";

/**
 * Bandeau du haut de la page Ventes : l'etat ACTUEL du tiroir, quelle que
 * soit la periode choisie dessous. Il remplace l'ancien ecran « Tiroir ».
 *
 * Tous les montants viennent de `computeSummary` (via DrawerStateProvider).
 * La tuile « Sorties » additionne deux de ses chiffres (depenses +
 * remboursements especes) pour l'affichage ; l'attendu, lui, n'est jamais
 * recalcule ici.
 */

export type DernierZ = { id: string; openedAt: string; closedAt: string | null; variance: string | null };

/** « 09:02 », « hier à 20:15 », « le 28/11 à 19:45 ». */
export function quandCourt(iso: string, maintenant = new Date()): string {
  const d = new Date(iso);
  const heure = d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  const jour = (x: Date) => x.toLocaleDateString("fr-FR");
  if (jour(d) === jour(maintenant)) return heure;
  const hier = new Date(maintenant);
  hier.setDate(hier.getDate() - 1);
  if (jour(d) === jour(hier)) return `hier à ${heure}`;
  return `le ${d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" })} à ${heure}`;
}

function texteEcart(variance: string | null): string {
  if (variance === null) return "écart non renseigné";
  const m = toMillimes(variance);
  return `écart ${m > 0 ? "+" : ""}${formatDT(variance)}`;
}

export function BandeauTiroir({
  charge,
  session,
  resume,
  derniereCloture,
  enLigne,
  onOuvrir,
  onSortie,
  onCloturer,
}: {
  charge: boolean;
  session: SessionTiroir | null;
  resume: ResumeTiroir | null;
  derniereCloture: DernierZ | null;
  enLigne: boolean;
  onOuvrir: () => void;
  onSortie: () => void;
  onCloturer: () => void;
}) {
  // Meme regle que les autres ecrans de la caisse : un geste qui demande le
  // serveur est grise hors ligne, avec la raison a portee de doigt.
  const horsLigne = !enLigne;
  const raisonHorsLigne = "Connexion requise pour cette action.";

  if (!charge) {
    return (
      <section aria-label="Tiroir" className="mb-6 rounded border border-pos-border bg-pos-surface p-4 text-sm text-pos-ink-3">
        Chargement du tiroir…
      </section>
    );
  }

  const ouvert = session?.status === "OPEN" && resume !== null;

  if (!ouvert) {
    return (
      <section aria-label="Tiroir" className="mb-6 rounded border border-pos-border bg-pos-surface p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="inline-flex items-center gap-2 text-sm font-semibold text-pos-ink">
              <span className="h-2.5 w-2.5 rounded-full bg-pos-ink-4" aria-hidden />
              Tiroir fermé
            </p>
            {derniereCloture?.closedAt && (
              <p className="mt-1 text-sm text-pos-ink-3">
                Clôturé {quandCourt(derniereCloture.closedAt)} · {texteEcart(derniereCloture.variance)} ·{" "}
                <Link
                  href={`/pos/cash-drawer/${derniereCloture.id}/rapport`}
                  className="text-pos-ink-2 underline underline-offset-2 hover:text-pos-ink"
                >
                  rapport Z
                </Link>
              </p>
            )}
            <p className="mt-2 text-sm text-pos-ink-2">{alerteCaisseFermee(false)}</p>
          </div>
          <button
            type="button"
            onClick={onOuvrir}
            disabled={horsLigne}
            title={horsLigne ? raisonHorsLigne : undefined}
            className="inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded bg-pos-accent px-5 font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            <Wallet size={18} /> Ouvrir la caisse
          </button>
        </div>
        {horsLigne && <p className="mt-2 text-xs text-pos-ink-3">{raisonHorsLigne}</p>}
      </section>
    );
  }

  const depensesM = toMillimes(resume.expensesTotal);
  const rembM = toMillimes(resume.cashRefundsTotal);
  const sorties = addMoney(resume.expensesTotal, resume.cashRefundsTotal);
  const sousLibelleSorties =
    depensesM > 0 && rembM > 0
      ? `dont ${formatDT(resume.expensesTotal)} de dépenses et ${formatDT(resume.cashRefundsTotal)} de remboursements`
      : rembM > 0
        ? "remboursements en espèces"
        : depensesM > 0
          ? "dépenses"
          : null;

  return (
    <section aria-label="Tiroir" className="mb-6 rounded border border-pos-border bg-pos-surface p-4">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="inline-flex items-center gap-2 text-sm font-semibold text-pos-ink">
            <span className="h-2.5 w-2.5 rounded-full bg-pos-accent" aria-hidden />
            Tiroir ouvert
          </p>
          <p className="mt-1 text-sm text-pos-ink-3">
            depuis {quandCourt(session.openedAt)}
            {session.employee?.displayName ? ` par ${session.employee.displayName}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onSortie}
            disabled={horsLigne}
            title={horsLigne ? raisonHorsLigne : undefined}
            className="inline-flex min-h-[44px] items-center gap-2 rounded border border-pos-border-strong bg-pos-surface px-4 text-sm font-medium text-pos-ink hover:bg-pos-highlight disabled:opacity-50"
          >
            <LogOut size={16} /> Sortie d&apos;argent
          </button>
          <button
            type="button"
            onClick={onCloturer}
            disabled={horsLigne}
            title={horsLigne ? raisonHorsLigne : undefined}
            className="inline-flex min-h-[44px] items-center gap-2 rounded bg-pos-accent px-5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            <Lock size={16} /> Clôturer la caisse
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Tuile libelle="Fond de caisse" valeur={formatDT(resume.openingFloat)} />
        <Tuile libelle="Espèces encaissées" valeur={`+ ${formatDT(resume.cashSalesTotal)}`} />
        <Tuile libelle="Sorties" valeur={`− ${formatDT(sorties)}`} sousLibelle={sousLibelleSorties} />
        <Tuile libelle="Attendu en caisse" valeur={formatDT(resume.expectedCash)} enAvant />
      </div>
      {horsLigne && <p className="mt-2 text-xs text-pos-ink-3">{raisonHorsLigne}</p>}
    </section>
  );
}

function Tuile({
  libelle,
  valeur,
  sousLibelle,
  enAvant,
}: {
  libelle: string;
  valeur: string;
  sousLibelle?: string | null;
  enAvant?: boolean;
}) {
  return (
    <div
      className={`min-w-0 rounded border px-3 py-3 ${
        enAvant ? "border-pos-accent bg-pos-accent-soft" : "border-pos-border bg-pos-bg"
      }`}
    >
      <p className="text-xs text-pos-ink-3">{libelle}</p>
      <p className={`mt-1 pos-mono text-lg ${enAvant ? "font-semibold text-pos-ink" : "text-pos-ink"}`}>{valeur}</p>
      {sousLibelle && <p className="mt-0.5 text-[11px] leading-tight text-pos-ink-3">{sousLibelle}</p>}
    </div>
  );
}
