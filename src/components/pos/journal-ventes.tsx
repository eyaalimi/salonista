"use client";

import Link from "next/link";
import { formatDT, toMillimes } from "@/lib/money";
import { libelleCategorieDepense } from "@/lib/depense-caisse";
import {
  estMouvement,
  formatEffet,
  grouperParJour,
  libelleMoyen,
  type LigneJournal,
} from "@/lib/journal-caisse";

/**
 * La liste « Ventes et mouvements » : un tableau a partir de `md`, des
 * cartes en dessous (le rail fait deja 56 px sur telephone, un tableau a
 * cinq colonnes y defilerait de cote).
 *
 * Chaque ligne porte son effet sur le tiroir : c'est ce qui permet a la
 * caissiere de comprendre, ligne par ligne, pourquoi l'attendu vaut ce qu'il
 * vaut. Sans `pos.cash_drawer`, la colonne n'existe pas (et l'API ne renvoie
 * de toute facon aucun effet).
 */

const STATUTS: Record<string, string> = {
  CREDIT: "À crédit",
  PARTIALLY_REFUNDED: "Remb. partiel",
  REFUNDED: "Remboursée",
  VOIDED: "Annulée",
  PENDING_SYNC: "En attente",
  DRAFT: "Brouillon",
};

/** Colonnes du tableau : heure, detail, paiement, montant, effet. */
const GRILLE_AVEC_EFFET = "md:grid-cols-[4rem_minmax(0,1fr)_9rem_8rem_8rem]";
const GRILLE_SANS_EFFET = "md:grid-cols-[4rem_minmax(0,1fr)_9rem_8rem]";

function heure(d: Date): string {
  return d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
}

function titreJour(jour: string): string {
  // Midi UTC : retombe sur le bon jour de calendrier a Tunis.
  return new Date(`${jour}T12:00:00Z`).toLocaleDateString("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "Africa/Tunis",
  });
}

function Pastille({ children, ton = "neutre" }: { children: React.ReactNode; ton?: "neutre" | "mouvement" | "credit" }) {
  const classes =
    ton === "mouvement"
      ? "border-pos-border-strong bg-pos-highlight text-pos-ink-2"
      : ton === "credit"
        ? "border-pos-warn text-pos-ink"
        : "border-pos-border bg-pos-bg text-pos-ink-2";
  return (
    <span className={`inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] ${classes}`}>
      {children}
    </span>
  );
}

type Vue = {
  lien: string | null;
  titre: string;
  detail: string | null;
  pastilles: React.ReactNode;
  montant: string;
  sousMontant: string | null;
  effet: React.ReactNode;
  barree: boolean;
};

function vueLigne(l: LigneJournal): Vue {
  const effetSimple = (
    <span className={l.effetTiroir !== null && toMillimes(l.effetTiroir) < 0 ? "text-pos-danger" : "text-pos-ink"}>
      {formatEffet(l.effetTiroir)}
    </span>
  );
  switch (l.type) {
    case "VENTE": {
      const credit = l.statut === "CREDIT";
      return {
        lien: `/pos/sales/${l.saleId}`,
        titre: l.resume || `Vente ${l.receiptNumber}`,
        detail: [l.cliente, l.receiptNumber, STATUTS[l.statut]].filter(Boolean).join(" · "),
        pastilles: (
          <>
            {l.paiements.map((p, i) => (
              <Pastille key={`${p.method}-${i}`}>{libelleMoyen(p.method)}</Pastille>
            ))}
            {credit && <Pastille ton="credit">Crédit</Pastille>}
          </>
        ),
        montant: formatDT(l.total),
        sousMontant: credit
          ? `payé ${formatDT(l.payeLeJour)} · reste ${formatDT(l.resteDu)}`
          : null,
        effet: effetSimple,
        barree: l.statut === "VOIDED",
      };
    }
    case "REGLEMENT_CREDIT":
      return {
        lien: `/pos/sales/${l.saleId}`,
        titre: "Règlement de crédit",
        detail: [l.cliente, l.receiptNumber, l.par && `reçu par ${l.par}`].filter(Boolean).join(" · "),
        pastilles: <Pastille>{libelleMoyen(l.method)}</Pastille>,
        montant: formatDT(l.amount),
        sousMontant: null,
        effet: effetSimple,
        barree: false,
      };
    case "REMBOURSEMENT":
      return {
        lien: `/pos/sales/${l.saleId}`,
        titre: "Remboursement",
        detail: [l.receiptNumber, l.par].filter(Boolean).join(" · "),
        pastilles: <Pastille ton={estMouvement(l) ? "mouvement" : "neutre"}>{libelleMoyen(l.method)}</Pastille>,
        montant: `− ${formatDT(l.amount)}`,
        sousMontant: null,
        effet: effetSimple,
        barree: false,
      };
    case "SORTIE":
      return {
        lien: null,
        titre: `Sortie d'argent · ${libelleCategorieDepense(l.categorie)}`,
        detail: [l.motif, l.par].filter(Boolean).join(" · "),
        pastilles: <Pastille ton="mouvement">Mouvement</Pastille>,
        montant: formatDT(l.amount),
        sousMontant: null,
        effet: effetSimple,
        barree: false,
      };
    case "OUVERTURE":
      return {
        lien: l.sessionId ? `/pos/cash-drawer/${l.sessionId}` : null,
        titre: "Ouverture de la caisse",
        detail: l.par ? `par ${l.par} · fond de caisse` : "fond de caisse",
        pastilles: <Pastille ton="mouvement">Mouvement</Pastille>,
        montant: formatDT(l.fond),
        sousMontant: null,
        effet: effetSimple,
        barree: false,
      };
    case "CLOTURE": {
      const ecartM = l.ecart === null ? 0 : toMillimes(l.ecart);
      return {
        lien: l.sessionId ? `/pos/cash-drawer/${l.sessionId}` : null,
        titre: "Clôture de la caisse",
        detail: "espèces comptées",
        pastilles: <Pastille ton="mouvement">Mouvement</Pastille>,
        montant: l.compte === null ? "—" : formatDT(l.compte),
        sousMontant: null,
        effet: (
          <span className={ecartM !== 0 ? "text-pos-danger" : "text-pos-ink-3"}>
            {l.ecart === null ? "—" : `écart ${ecartM > 0 ? "+" : ""}${formatDT(l.ecart)}`}
          </span>
        ),
        barree: false,
      };
    }
  }
}

function Ligne({ ligne, avecEffet }: { ligne: LigneJournal; avecEffet: boolean }) {
  const v = vueLigne(ligne);
  const teinte = estMouvement(ligne) ? "bg-pos-highlight/50" : "bg-pos-surface";
  const barre = v.barree ? "line-through text-pos-ink-3" : "";
  const contenu = (
    <>
      {/* Tableau (md et plus) */}
      <div className={`hidden items-center gap-3 px-4 py-2.5 md:grid ${avecEffet ? GRILLE_AVEC_EFFET : GRILLE_SANS_EFFET}`}>
        <span className="pos-mono text-xs text-pos-ink-3">{heure(ligne.at)}</span>
        <span className="min-w-0">
          <span className={`block truncate text-sm text-pos-ink ${barre}`}>{v.titre}</span>
          {v.detail && <span className="block truncate text-xs text-pos-ink-3">{v.detail}</span>}
        </span>
        <span className="flex flex-wrap gap-1">{v.pastilles}</span>
        <span className="text-right">
          <span className={`block pos-mono text-sm text-pos-ink ${barre}`}>{v.montant}</span>
          {v.sousMontant && <span className="block text-[11px] text-pos-ink-3">{v.sousMontant}</span>}
        </span>
        {avecEffet && <span className="text-right pos-mono text-sm">{v.effet}</span>}
      </div>

      {/* Carte (telephone) */}
      <div className="px-3 py-3 md:hidden">
        <div className="flex items-baseline justify-between gap-2">
          <span className="pos-mono text-xs text-pos-ink-3">{heure(ligne.at)}</span>
          <span className={`pos-mono text-sm font-medium text-pos-ink ${barre}`}>{v.montant}</span>
        </div>
        <div className="mt-1 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className={`truncate text-sm text-pos-ink ${barre}`}>{v.titre}</p>
            {v.detail && <p className="truncate text-xs text-pos-ink-3">{v.detail}</p>}
            {v.sousMontant && <p className="text-[11px] text-pos-ink-3">{v.sousMontant}</p>}
            <div className="mt-1.5 flex flex-wrap gap-1">{v.pastilles}</div>
          </div>
          {avecEffet && <span className="shrink-0 pos-mono text-sm">{v.effet}</span>}
        </div>
      </div>
    </>
  );

  return v.lien ? (
    <li>
      <Link href={v.lien} className={`block min-h-[44px] ${teinte} hover:bg-pos-highlight`}>
        {contenu}
      </Link>
    </li>
  ) : (
    <li className={`min-h-[44px] ${teinte}`}>{contenu}</li>
  );
}

export function JournalVentes({
  lignes,
  avecEffet,
  intertitres,
}: {
  lignes: LigneJournal[];
  avecEffet: boolean;
  /** Un intertitre par jour : seulement sur une periode de plusieurs jours. */
  intertitres: boolean;
}) {
  const groupes = intertitres ? grouperParJour(lignes) : [{ jour: "", lignes }];
  return (
    <div className="overflow-hidden rounded border border-pos-border">
      <div
        className={`hidden gap-3 border-b border-pos-border bg-pos-bg px-4 py-2 text-xs text-pos-ink-3 md:grid ${
          avecEffet ? GRILLE_AVEC_EFFET : GRILLE_SANS_EFFET
        }`}
      >
        <span>Heure</span>
        <span>Détail</span>
        <span>Paiement</span>
        <span className="text-right">Montant</span>
        {avecEffet && <span className="text-right">Effet tiroir</span>}
      </div>
      {groupes.map((g) => (
        <section key={g.jour || "tout"} aria-label={g.jour ? titreJour(g.jour) : undefined}>
          {g.jour && (
            <h3 className="border-b border-pos-border bg-pos-bg px-4 py-1.5 text-xs font-semibold capitalize text-pos-ink-2">
              {titreJour(g.jour)}
            </h3>
          )}
          <ul className="divide-y divide-pos-border">
            {g.lignes.map((l) => (
              <Ligne key={l.id} ligne={l} avecEffet={avecEffet} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
