"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { History } from "lucide-react";
import { formatDT, toMillimes } from "@/lib/money";

/**
 * Historique complet des sessions de tiroir — reprise telle quelle de
 * l'ancienne page « Tiroir », fusionnee depuis dans « Ventes ». La page
 * Ventes n'affiche que les trois derniers rapports Z ; tout le reste est ici.
 */

type Session = {
  id: string;
  status: string;
  openedAt: string;
  closedAt: string | null;
  openingFloat: string;
  closingCount: string | null;
  variance: string | null;
  employee: { id: string; displayName: string; role: string };
};

const STATUS_LABELS: Record<string, string> = {
  OPEN: "Ouverte",
  CLOSED: "Fermée",
  RECONCILED: "Rapprochée",
};

/** Meme code couleur que la fenetre de cloture : 0, moins de 5 DT, au-dela. */
function couleurEcart(variance: string | null): string {
  if (variance === null) return "text-pos-ink-3";
  const m = Math.abs(toMillimes(variance));
  if (m === 0) return "text-pos-accent";
  return m < 5000 ? "text-pos-warn" : "text-pos-danger";
}

export function CashDrawerHistoryClient() {
  const [sessions, setSessions] = useState<Session[] | null>(null);

  useEffect(() => {
    let actif = true;
    fetch("/api/pos/cash-drawer", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : []))
      .then((data: Session[]) => {
        if (actif) setSessions(data.filter((s) => s.status !== "OPEN"));
      })
      .catch(() => {
        if (actif) setSessions([]);
      });
    return () => {
      actif = false;
    };
  }, []);

  return (
    <div className="mx-auto max-w-5xl p-4 md:p-6">
      <div className="mb-4 flex items-start justify-between gap-3 md:mb-6 md:items-center">
        <h1 className="flex items-center gap-2 text-xl font-semibold text-pos-ink md:text-2xl">
          <History size={22} /> Rapports Z
        </h1>
        <Link
          href="/pos/sales"
          className="inline-flex min-h-[44px] shrink-0 items-center text-sm text-pos-ink-2 hover:text-pos-ink"
        >
          ← Ventes
        </Link>
      </div>

      {sessions === null ? (
        <p className="text-sm text-pos-ink-3">Chargement…</p>
      ) : sessions.length === 0 ? (
        <p className="rounded border border-pos-border bg-pos-surface px-4 py-12 text-center text-sm text-pos-ink-3">
          Aucune session clôturée.
        </p>
      ) : (
        <ul className="space-y-2">
          {sessions.map((s) => (
            <li key={s.id}>
              <Link
                href={`/pos/cash-drawer/${s.id}`}
                className="flex min-h-[44px] items-center justify-between gap-3 rounded border border-pos-border bg-pos-surface px-4 py-3 hover:bg-pos-highlight"
              >
                <div className="min-w-0 text-sm">
                  <div className="font-medium text-pos-ink">
                    {new Date(s.openedAt).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}
                    {s.closedAt && (
                      <>
                        <span className="mx-1 text-pos-ink-3">→</span>
                        {new Date(s.closedAt).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}
                      </>
                    )}
                  </div>
                  <div className="mt-0.5 text-xs text-pos-ink-3">
                    Fond <span className="pos-mono">{formatDT(s.openingFloat)}</span>
                    {s.closingCount !== null && (
                      <>
                        {" "}· Compté <span className="pos-mono">{formatDT(s.closingCount)}</span>
                      </>
                    )}{" "}
                    · {STATUS_LABELS[s.status] ?? s.status} · {s.employee.displayName}
                  </div>
                </div>
                <div className={`shrink-0 pos-mono text-sm font-semibold ${couleurEcart(s.variance)}`}>
                  Écart{" "}
                  {s.variance === null
                    ? "—"
                    : `${toMillimes(s.variance) > 0 ? "+" : ""}${formatDT(s.variance)}`}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
