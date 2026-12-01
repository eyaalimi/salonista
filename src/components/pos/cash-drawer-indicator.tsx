"use client";

import { useState } from "react";
import { formatDT } from "@/lib/money";
import { useDrawerState } from "@/components/pos/drawer-state";
import { ClotureCaisseModal, OuvertureCaisseModal } from "@/components/pos/drawer-modals";

// `employeeName` reste dans le type pour les appelants, mais ne sert plus :
// il n'alimentait que la fenetre de depense, desormais integree a la fermeture.
export function CashDrawerIndicator({ canOpen }: { canOpen: boolean; employeeName?: string }) {
  // L'etat vient du fournisseur partage (drawer-state.tsx) : le rail et la
  // page Ventes lisent le meme, sans second appel reseau.
  const { session, resume: summary, refresh } = useDrawerState();
  const [open, setOpen] = useState(false);
  const [openingModal, setOpeningModal] = useState(false);
  const [closingModal, setClosingModal] = useState(false);

  const isOpen = session?.status === "OPEN";

  return (
    <>
      <button
        type="button"
        onClick={() => (isOpen ? setOpen(true) : canOpen ? setOpeningModal(true) : null)}
        disabled={!canOpen && !isOpen}
        className="inline-flex items-center gap-2 text-xs hover:text-white/100 shrink-0"
        title={
          isOpen && session
            ? `Caisse ouverte par ${session.employee?.displayName ?? "—"} · Fond ${formatDT(session.openingFloat ?? "0.000")}`
            : "Ouvrir la caisse"
        }
      >
        <span
          className={`h-2 w-2 rounded-full ${isOpen ? "bg-pos-accent" : "bg-pos-danger"}`}
        />
        {isOpen && session ? (
          <span className="flex items-center gap-2">
            <span className="pos-mono">
              <span className="hidden sm:inline">Caisse · </span>
              {formatDT(summary?.expectedCash ?? "0.000")}
            </span>
            <span className="hidden md:inline text-[10px] text-pos-ink-4">
              · Ouverte par {session.employee?.displayName ?? "—"} · Fond {formatDT(session.openingFloat ?? "0.000")}
            </span>
          </span>
        ) : (
          <span>
            <span className="hidden sm:inline">Ouvrir caisse</span>
            <span className="sm:hidden">Ouvrir</span>
          </span>
        )}
      </button>

      {open && session && summary && (
        <div className="fixed inset-0 z-40 flex">
          <button
            aria-label="Fermer"
            onClick={() => setOpen(false)}
            className="flex-1 bg-black/30"
          />
          <aside className="w-full max-w-sm bg-creme p-6 shadow-xl overflow-y-auto">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="ds-display text-xl text-prune">Caisse</h2>
              <button
                onClick={() => setOpen(false)}
                aria-label="Fermer"
                className="ds-focus p-2 text-prune/70 hover:text-prune"
              >
                ✕
              </button>
            </div>
            <p className="mb-1 text-sm text-prune/70">
              Ouverte le {new Date(session.openedAt).toLocaleString("fr-FR")}
            </p>
            {session.employee?.displayName && (
              <p className="mb-4 text-sm text-prune">
                Par <strong>{session.employee.displayName}</strong> · Fond{" "}
                <strong>{formatDT(session.openingFloat ?? summary.openingFloat)}</strong>
              </p>
            )}
            <dl className="space-y-2 text-sm mb-6">
              <Row label="Fond initial" value={formatDT(summary.openingFloat)} />
              <Row label="Ventes cash" value={formatDT(summary.cashSalesTotal)} />
              <Row label="Remboursements cash" value={`-${formatDT(summary.cashRefundsTotal)}`} />
              {/* Les depenses etaient deja soustraites de l'attendu, mais
                  n'apparaissaient nulle part : l'attendu semblait faux. */}
              <Row label="Dépenses" value={`-${formatDT(summary.expensesTotal)}`} />
              <Row
                label="Attendu en caisse"
                value={formatDT(summary.expectedCash)}
                emphasis
              />
            </dl>
            {/*
              UN SEUL BOUTON. « + Depense » et « Fermer la caisse » etaient
              deux gestes separes, alors qu'en fin de journee ils se suivent :
              on note ce qui est sorti du tiroir, PUIS on compte. La fermeture
              contient desormais sa section Depenses, avant le comptage.
              Une depense en cours de journee se note depuis la page Ventes
              (bouton « Sortie d'argent »).
            */}
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setClosingModal(true);
              }}
              className="ds-press ds-focus min-h-[48px] w-full rounded-[var(--radius-pill)] bg-rose text-base font-medium text-prune"
            >
              Fermer la caisse
            </button>
          </aside>
        </div>
      )}

      {openingModal && (
        <OuvertureCaisseModal
          onClose={() => setOpeningModal(false)}
          onOpened={async () => {
            setOpeningModal(false);
            await refresh();
          }}
        />
      )}

      {closingModal && session && summary && (
        <ClotureCaisseModal
          sessionId={session.id}
          summary={summary}
          // Une depense ajoutee pendant la fermeture fait baisser l'attendu :
          // il faut le relire AVANT que la caissiere compte.
          onRefresh={refresh}
          onClose={() => setClosingModal(false)}
          onClosed={async () => {
            setClosingModal(false);
            await refresh();
          }}
        />
      )}
    </>
  );
}

function Row({ label, value, emphasis }: { label: string; value: string; emphasis?: boolean }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-prune/70">{label}</dt>
      {/* Le montant DOIT porter sa couleur : sans classe il heritait du
          contexte et devenait illisible sur le fond creme du panneau. */}
      <dd className={`text-prune tabular-nums ${emphasis ? "font-semibold" : ""}`}>
        {value}
      </dd>
    </div>
  );
}
