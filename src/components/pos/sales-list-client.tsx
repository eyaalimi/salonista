"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Wallet } from "lucide-react";
import { formatDT } from "@/lib/money";
import {
  correspondFiltre,
  libelleMoyen,
  pucesJournal,
  type FiltreJournal,
  type LigneJournal,
} from "@/lib/journal-caisse";
import { useDrawerState } from "@/components/pos/drawer-state";
import { useOnlineStatus } from "@/components/pos/online-status";
import { BandeauTiroir, quandCourt, type DernierZ } from "@/components/pos/bandeau-tiroir";
import { JournalVentes } from "@/components/pos/journal-ventes";
import { ClotureCaisseModal, OuvertureCaisseModal } from "@/components/pos/drawer-modals";
import { ExpenseModal } from "@/components/pos/expense-modal";

/**
 * Ventes — l'ecran qui reunit l'ancien « Ventes » et l'ancien « Tiroir ».
 *
 * En haut, l'etat ACTUEL du tiroir (avec `pos.cash_drawer`). Dessous, une
 * seule liste chronologique ou les ventes et les mouvements du tiroir se
 * melent, chacun avec son effet sur l'attendu en caisse. Le but : que la
 * caissiere puisse expliquer l'attendu sans changer d'ecran.
 */

type Periode = "jour" | "7j" | "periode";

type Totaux = {
  nombreVentes: number;
  totalVentes: string;
  parMoyen: { method: string; amount: string }[];
  reglementsCredit: string;
};

type Reponse = {
  lignes: LigneJournal[];
  totaux: Totaux;
  tronque: boolean;
  limite: number;
  tiroir: { derniersZ: DernierZ[] } | null;
};

/** AAAA-MM-JJ en heure LOCALE (toISOString basculerait sur la veille a Tunis). */
function jourLocal(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function bornes(periode: Periode, du: string, au: string): { de: Date; a: Date } {
  const debut = (j: string) => new Date(`${j}T00:00:00`);
  const fin = (j: string) => new Date(`${j}T23:59:59.999`);
  const aujourdhui = jourLocal(new Date());
  if (periode === "jour") return { de: debut(aujourdhui), a: fin(aujourdhui) };
  if (periode === "7j") {
    const d = new Date();
    d.setDate(d.getDate() - 6);
    return { de: debut(jourLocal(d)), a: fin(aujourdhui) };
  }
  return du <= au ? { de: debut(du), a: fin(au) } : { de: debut(au), a: fin(du) };
}

/** Les dates arrivent en texte dans le JSON : on les rend a `Date`. */
function relire(r: Reponse): Reponse {
  return { ...r, lignes: r.lignes.map((l) => ({ ...l, at: new Date(l.at as unknown as string) })) };
}

export function SalesListClient({ voitTiroir }: { voitTiroir: boolean }) {
  const { online } = useOnlineStatus();
  const tiroir = useDrawerState();

  const [periode, setPeriode] = useState<Periode>("jour");
  const [du, setDu] = useState(() => jourLocal(new Date()));
  const [au, setAu] = useState(() => jourLocal(new Date()));
  const [recherche, setRecherche] = useState("");
  const [filtre, setFiltre] = useState<FiltreJournal>("TOUT");
  const [donnees, setDonnees] = useState<Reponse | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  const [fenetre, setFenetre] = useState<"ouverture" | "cloture" | "sortie" | null>(null);

  // Le journal se recharge quand la periode change, apres un geste sur le
  // tiroir (`version`), et quand le tiroir change d'etat ailleurs — par
  // exemple ferme depuis la barre du haut.
  const cleTiroir = `${tiroir.ouvert}-${tiroir.session?.id ?? ""}`;
  useEffect(() => {
    let actif = true;
    const { de, a } = bornes(periode, du, au);
    const params = new URLSearchParams({ from: de.toISOString(), to: a.toISOString() });
    fetch(`/api/pos/journal?${params}`, { cache: "no-store" })
      .then(async (res) => {
        if (!actif) return;
        if (!res.ok) {
          const d = await res.json().catch(() => ({}));
          setErreur(d?.error ?? "Chargement impossible.");
          return;
        }
        setErreur(null);
        setDonnees(relire((await res.json()) as Reponse));
      })
      .catch(() => {
        if (actif) setErreur("Hors ligne : la liste se mettra à jour au retour de la connexion.");
      });
    return () => {
      actif = false;
    };
  }, [periode, du, au, version, cleTiroir]);

  async function apresGeste() {
    await tiroir.refresh();
    setVersion((v) => v + 1);
  }

  const avecTiroir = voitTiroir && donnees?.tiroir != null;
  const puces = donnees ? pucesJournal(donnees.lignes, avecTiroir) : [];
  // Une puce qui disparait (changement de periode) ne doit pas laisser une
  // liste vide sans raison visible.
  const filtreActif = puces.some((p) => p.filtre === filtre) ? filtre : "TOUT";

  const lignes = useMemo(() => {
    if (!donnees) return [];
    const q = recherche.trim().toLowerCase();
    return donnees.lignes.filter((l) => {
      if (!correspondFiltre(l, filtreActif)) return false;
      if (!q) return true;
      const texte = [
        "receiptNumber" in l ? l.receiptNumber : "",
        "cliente" in l ? l.cliente : "",
        "resume" in l ? l.resume : "",
        "motif" in l ? l.motif : "",
        "total" in l ? l.total : "",
        "amount" in l ? l.amount : "",
      ]
        .join(" ")
        .toLowerCase();
      return texte.includes(q);
    });
  }, [donnees, filtreActif, recherche]);

  const derniersZ = donnees?.tiroir?.derniersZ ?? [];
  const aujourdhui = new Date().toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });

  return (
    <div className="mx-auto max-w-7xl p-4 md:p-6">
      {/* En-tete */}
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3 md:mb-6">
        <div>
          <h1 className="text-2xl font-semibold text-pos-ink">Ventes</h1>
          <p className="text-sm capitalize text-pos-ink-3">{aujourdhui}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Période" className="inline-flex overflow-hidden rounded border border-pos-border">
            {(
              [
                ["jour", "Aujourd'hui"],
                ["7j", "7 jours"],
                ["periode", "Période"],
              ] as const
            ).map(([valeur, libelle]) => (
              <button
                key={valeur}
                type="button"
                aria-pressed={periode === valeur}
                onClick={() => setPeriode(valeur)}
                className={`min-h-[44px] px-3 text-sm ${
                  periode === valeur ? "bg-pos-ink text-pos-surface" : "bg-pos-surface text-pos-ink-2 hover:bg-pos-highlight"
                }`}
              >
                {libelle}
              </button>
            ))}
          </div>
          {periode === "periode" && (
            <div className="flex items-center gap-2">
              <label className="sr-only" htmlFor="ventes-du">Du</label>
              <input
                id="ventes-du"
                type="date"
                value={du}
                onChange={(e) => setDu(e.target.value)}
                className="min-h-[44px] rounded border border-pos-border bg-pos-surface px-2 text-sm"
              />
              <span className="text-sm text-pos-ink-3">au</span>
              <label className="sr-only" htmlFor="ventes-au">Au</label>
              <input
                id="ventes-au"
                type="date"
                value={au}
                onChange={(e) => setAu(e.target.value)}
                className="min-h-[44px] rounded border border-pos-border bg-pos-surface px-2 text-sm"
              />
            </div>
          )}
        </div>
      </div>

      {voitTiroir && (
        <BandeauTiroir
          charge={tiroir.charge}
          session={tiroir.session}
          resume={tiroir.resume}
          derniereCloture={derniersZ[0] ?? null}
          enLigne={online}
          onOuvrir={() => setFenetre("ouverture")}
          onSortie={() => setFenetre("sortie")}
          onCloturer={() => setFenetre("cloture")}
        />
      )}

      <div className="xl:grid xl:grid-cols-[minmax(0,1fr)_18rem] xl:gap-6">
        {/* Liste */}
        <section aria-labelledby="titre-journal" className="min-w-0">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 id="titre-journal" className="font-semibold text-pos-ink">
              Ventes et mouvements
            </h2>
            <input
              type="search"
              value={recherche}
              onChange={(e) => setRecherche(e.target.value)}
              placeholder="N° reçu, cliente, montant…"
              aria-label="Rechercher une vente"
              className="min-h-[44px] w-full rounded border border-pos-border bg-pos-surface px-3 text-sm md:w-64"
            />
          </div>

          {puces.length > 1 && (
            <div role="group" aria-label="Filtrer" className="mb-3 flex flex-wrap gap-2">
              {puces.map((p) => (
                <button
                  key={p.filtre}
                  type="button"
                  aria-pressed={filtreActif === p.filtre}
                  onClick={() => setFiltre(p.filtre)}
                  className={`min-h-[44px] rounded-full border px-3 text-sm ${
                    filtreActif === p.filtre
                      ? "border-pos-ink bg-pos-ink text-pos-surface"
                      : "border-pos-border bg-pos-surface text-pos-ink-2 hover:bg-pos-highlight"
                  }`}
                >
                  {p.libelle} <span className="pos-mono text-xs opacity-80">{p.nombre}</span>
                </button>
              ))}
            </div>
          )}

          {erreur && (
            <p role="alert" className="mb-3 rounded border border-pos-border bg-pos-surface p-3 text-sm text-pos-ink-2">
              {erreur}
            </p>
          )}

          {!donnees ? (
            !erreur && <p className="text-sm text-pos-ink-3">Chargement…</p>
          ) : donnees.lignes.length === 0 ? (
            <div className="rounded border border-pos-border bg-pos-surface p-8 text-center">
              <p className="text-sm text-pos-ink-2">
                {periode === "jour" ? "Aucune vente aujourd'hui." : "Aucune vente sur cette période."}
              </p>
              {voitTiroir && tiroir.charge && !tiroir.ouvert && (
                <button
                  type="button"
                  onClick={() => setFenetre("ouverture")}
                  disabled={!online}
                  className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded bg-pos-accent px-5 font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  <Wallet size={18} /> Ouvrir la caisse
                </button>
              )}
            </div>
          ) : lignes.length === 0 ? (
            <p className="rounded border border-pos-border bg-pos-surface p-8 text-center text-sm text-pos-ink-3">
              Aucune ligne ne correspond.
            </p>
          ) : (
            <JournalVentes
              lignes={lignes}
              avecEffet={avecTiroir}
              intertitres={periode !== "jour"}
            />
          )}

          {donnees && donnees.lignes.length > 0 && (
            <div className="mt-3 flex flex-wrap justify-between gap-x-6 gap-y-1 rounded border border-pos-border bg-pos-bg px-4 py-3 text-sm">
              <span className="text-pos-ink-2">
                Total des ventes ({donnees.totaux.nombreVentes}) :{" "}
                <strong className="pos-mono text-pos-ink">{formatDT(donnees.totaux.totalVentes)}</strong>
              </span>
              {/* L'attendu n'a de sens que pour la journee en cours, tiroir
                  ouvert : sur 7 jours, il melangerait plusieurs tiroirs. */}
              {periode === "jour" && voitTiroir && tiroir.ouvert && tiroir.resume && (
                <span className="text-pos-ink-2">
                  Attendu en caisse :{" "}
                  <strong className="pos-mono text-pos-ink">{formatDT(tiroir.resume.expectedCash)}</strong>
                </span>
              )}
            </div>
          )}
          {donnees?.tronque && (
            <p className="mt-2 text-xs text-pos-ink-3">
              Seules les {donnees.limite} ventes les plus récentes sont affichées : réduis la période pour tout voir.
            </p>
          )}
        </section>

        {/* Colonne de droite (passe sous la liste sur ecran etroit) */}
        <aside className="mt-6 space-y-4 xl:mt-0">
          {donnees && donnees.totaux.parMoyen.length > 0 && (
            <section aria-labelledby="titre-moyens" className="rounded border border-pos-border bg-pos-surface p-4">
              <h2 id="titre-moyens" className="mb-2 font-semibold text-pos-ink">
                Par moyen de paiement
              </h2>
              <dl className="space-y-1 text-sm">
                {donnees.totaux.parMoyen.map((m) => (
                  <div key={m.method} className="flex justify-between gap-3">
                    <dt className="text-pos-ink-2">{libelleMoyen(m.method)}</dt>
                    <dd className="pos-mono text-pos-ink">{formatDT(m.amount)}</dd>
                  </div>
                ))}
                <div className="flex justify-between gap-3 border-t border-pos-border pt-1 font-semibold">
                  <dt className="text-pos-ink">Total</dt>
                  <dd className="pos-mono text-pos-ink">{formatDT(donnees.totaux.totalVentes)}</dd>
                </div>
              </dl>
              {Number(donnees.totaux.reglementsCredit) > 0 && (
                <p className="mt-2 text-xs text-pos-ink-3">
                  Et {formatDT(donnees.totaux.reglementsCredit)} reçus sur des crédits plus anciens.
                </p>
              )}
            </section>
          )}

          {avecTiroir && (
            <section aria-labelledby="titre-z" className="rounded border border-pos-border bg-pos-surface p-4">
              <h2 id="titre-z" className="mb-2 font-semibold text-pos-ink">
                Derniers rapports Z
              </h2>
              {derniersZ.length === 0 ? (
                <p className="text-sm text-pos-ink-3">Aucune clôture pour l&apos;instant.</p>
              ) : (
                <ul className="divide-y divide-pos-border">
                  {derniersZ.map((z) => {
                    const ecartNul = z.variance === null || Number(z.variance) === 0;
                    return (
                      <li key={z.id}>
                        <Link
                          href={`/pos/cash-drawer/${z.id}/rapport`}
                          className="flex min-h-[44px] items-center justify-between gap-3 text-sm hover:bg-pos-highlight"
                        >
                          <span className="text-pos-ink-2">{z.closedAt ? quandCourt(z.closedAt) : "—"}</span>
                          <span className={`pos-mono ${ecartNul ? "text-pos-ink-3" : "text-pos-danger"}`}>
                            {z.variance === null
                              ? "—"
                              : `${Number(z.variance) > 0 ? "+" : ""}${formatDT(z.variance)}`}
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
              <Link
                href="/pos/cash-drawer/historique"
                className="mt-2 inline-flex min-h-[44px] items-center text-sm text-pos-ink-2 underline underline-offset-2 hover:text-pos-ink"
              >
                Tous les rapports
              </Link>
            </section>
          )}
        </aside>
      </div>

      {fenetre === "ouverture" && (
        <OuvertureCaisseModal
          onClose={() => setFenetre(null)}
          onOpened={async () => {
            setFenetre(null);
            await apresGeste();
          }}
        />
      )}
      {fenetre === "cloture" && tiroir.session && tiroir.resume && (
        <ClotureCaisseModal
          sessionId={tiroir.session.id}
          summary={tiroir.resume}
          onRefresh={tiroir.refresh}
          onClose={() => setFenetre(null)}
          onClosed={async () => {
            setFenetre(null);
            await apresGeste();
          }}
        />
      )}
      {fenetre === "sortie" && (
        <ExpenseModal
          employeeName={tiroir.session?.employee?.displayName ?? ""}
          onClose={() => setFenetre(null)}
          onCreated={apresGeste}
        />
      )}
    </div>
  );
}
