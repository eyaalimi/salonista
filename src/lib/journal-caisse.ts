/**
 * Journal de caisse : la liste unique de l'ecran Ventes, ou se melent les
 * ventes et les mouvements du tiroir.
 *
 * Son but n'est pas d'economiser une entree de menu : c'est de rendre
 * l'attendu en caisse EXPLICABLE. Chaque ligne porte son « effet tiroir »,
 * et la somme des effets d'une session doit retomber, au millime pres, sur
 * l'`expectedCash` de `computeSummary` (cash-drawer.ts). Si ce n'etait pas le
 * cas, l'ecran mentirait a la caissiere au moment ou elle compte.
 *
 * D'ou la regle de ce fichier : il ne REDEFINIT rien. Chaque effet reprend
 * exactement le filtre de `computeSummary` :
 *
 *  - paiement : compte s'il est en ESPECES et rattache a une session
 *    (`cashDrawerSessionId`), quel que soit le statut de la vente — c'est ce
 *    que fait `computeSummary`, qui ne lit que la table `Payment` ;
 *  - remboursement : compte s'il est en ESPECES et tombe dans la fenetre
 *    d'une session (`openedAt <= date <= closedAt`) — `computeSummary` les
 *    rattache par l'heure, pas par un lien, les sessions etant partagees ;
 *  - depense : compte pour sa session.
 *
 * Fonctions pures, sans Prisma : testees sans base (journal-caisse.test.ts).
 */

import { fromMillimes, toMillimes, type Money } from "@/lib/money";
import { METHODES_ESPECES } from "@/lib/caisse-ouverte";
import { STATUTS_VENTE_REALISEE } from "@/lib/statut-vente";
import { jourTunis } from "@/lib/credit";

// ---------------------------------------------------------------------------
// Donnees d'entree (deja chargees par la route)
// ---------------------------------------------------------------------------

export type PaiementSource = {
  id: string;
  saleId: string;
  method: string;
  amount: Money;
  cashDrawerSessionId: string | null;
  isCreditSettlement: boolean;
  createdAt: Date;
};

export type VenteSource = {
  id: string;
  receiptNumber: string;
  status: string;
  total: Money;
  amountDue: Money;
  /** `closedAt ?? createdAt` — le champ que lit le rapport Z. */
  date: Date;
  cliente: string | null;
  resume: string;
  /** Paiements faits AU MOMENT de la vente (hors reglements de credit). */
  paiements: PaiementSource[];
};

export type ReglementSource = PaiementSource & {
  receiptNumber: string;
  cliente: string | null;
  par: string | null;
};

export type RemboursementSource = {
  id: string;
  saleId: string;
  receiptNumber: string;
  method: string;
  amount: Money;
  createdAt: Date;
  par: string | null;
};

export type DepenseSource = {
  id: string;
  sessionId: string;
  amount: Money;
  categorie: string;
  motif: string;
  par: string | null;
  createdAt: Date;
};

export type SessionSource = {
  id: string;
  openedAt: Date;
  closedAt: Date | null;
  openingFloat: Money;
  closingCount: Money | null;
  variance: Money | null;
  ouvertePar: string | null;
};

// ---------------------------------------------------------------------------
// Lignes du journal
// ---------------------------------------------------------------------------

/**
 * `effetTiroir` : montant signe en DT (« 45.000 », « -30.000 », « 0.000 »).
 * `null` quand l'appelant n'a pas le droit de voir le tiroir (`sansTiroir`).
 * `sessionId` : la session dont la ligne fait bouger l'attendu, sinon null.
 */
type Effet = { effetTiroir: string | null; sessionId: string | null };

export type LigneJournal =
  | ({
      type: "VENTE";
      id: string;
      at: Date;
      saleId: string;
      receiptNumber: string;
      resume: string;
      cliente: string | null;
      paiements: { method: string; amount: string }[];
      total: string;
      /** Ce que la cliente a paye le jour meme (utile pour une vente a credit). */
      payeLeJour: string;
      /** Reste du ACTUEL d'une vente a credit, sinon « 0.000 ». */
      resteDu: string;
      statut: string;
    } & Effet)
  | ({
      type: "REGLEMENT_CREDIT";
      id: string;
      at: Date;
      saleId: string;
      receiptNumber: string;
      cliente: string | null;
      method: string;
      amount: string;
      par: string | null;
    } & Effet)
  | ({
      type: "REMBOURSEMENT";
      id: string;
      at: Date;
      saleId: string;
      receiptNumber: string;
      method: string;
      amount: string;
      par: string | null;
    } & Effet)
  | ({
      type: "SORTIE";
      id: string;
      at: Date;
      categorie: string;
      motif: string;
      amount: string;
      par: string | null;
    } & Effet)
  | ({
      type: "OUVERTURE";
      id: string;
      at: Date;
      fond: string;
      par: string | null;
    } & Effet)
  | ({
      type: "CLOTURE";
      id: string;
      at: Date;
      compte: string | null;
      ecart: string | null;
    } & Effet);

export type TypeLigne = LigneJournal["type"];

const ZERO = "0.000";

function estEspeces(method: string): boolean {
  return (METHODES_ESPECES as readonly string[]).includes(method);
}

function dansPeriode(d: Date, de: Date, a: Date): boolean {
  const t = d.getTime();
  return t >= de.getTime() && t <= a.getTime();
}

/**
 * La session dont la fenetre contient cet instant — meme regle que le filtre
 * des remboursements de `computeSummary` (bornes incluses).
 */
export function sessionContenant(at: Date, sessions: SessionSource[]): SessionSource | null {
  const t = at.getTime();
  // Les sessions ne se chevauchent pas (une seule ouverte a la fois). En cas
  // d'egalite de bornes — fermeture et reouverture a la meme seconde — la
  // plus recente l'emporte, comme `findOpenSession`.
  const triees = [...sessions].sort((x, y) => y.openedAt.getTime() - x.openedAt.getTime());
  for (const s of triees) {
    if (s.openedAt.getTime() <= t && (s.closedAt === null || t <= s.closedAt.getTime())) return s;
  }
  return null;
}

/**
 * Ordre d'affichage a heure egale, du plus recent au plus ancien : la
 * cloture ferme la journee (en haut), l'ouverture la commence (en bas).
 */
const RANG: Record<TypeLigne, number> = {
  CLOTURE: 0,
  REMBOURSEMENT: 1,
  SORTIE: 2,
  REGLEMENT_CREDIT: 3,
  VENTE: 4,
  OUVERTURE: 5,
};

export function construireJournal(args: {
  ventes: VenteSource[];
  reglements: ReglementSource[];
  remboursements: RemboursementSource[];
  depenses: DepenseSource[];
  sessions: SessionSource[];
  de: Date;
  a: Date;
}): LigneJournal[] {
  const { de, a, sessions } = args;
  const lignes: LigneJournal[] = [];

  for (const v of args.ventes) {
    if (!dansPeriode(v.date, de, a)) continue;
    // Seuls les paiements du jour de la vente : un versement ulterieur a sa
    // propre ligne, a sa propre date.
    const duJour = v.paiements.filter((p) => !p.isCreditSettlement);
    let effetM = 0;
    let sessionId: string | null = null;
    for (const p of duJour) {
      if (estEspeces(p.method) && p.cashDrawerSessionId) {
        effetM += toMillimes(p.amount);
        sessionId = p.cashDrawerSessionId;
      }
    }
    const payeM = duJour.reduce((s, p) => s + toMillimes(p.amount), 0);
    lignes.push({
      type: "VENTE",
      id: `vente-${v.id}`,
      at: v.date,
      saleId: v.id,
      receiptNumber: v.receiptNumber,
      resume: v.resume,
      cliente: v.cliente,
      paiements: duJour.map((p) => ({ method: p.method, amount: fromMillimes(toMillimes(p.amount)) })),
      total: fromMillimes(toMillimes(v.total)),
      payeLeJour: fromMillimes(payeM),
      resteDu: v.status === "CREDIT" ? fromMillimes(toMillimes(v.amountDue)) : ZERO,
      statut: v.status,
      effetTiroir: fromMillimes(effetM),
      sessionId,
    });
  }

  for (const r of args.reglements) {
    if (!dansPeriode(r.createdAt, de, a)) continue;
    const compte = estEspeces(r.method) && r.cashDrawerSessionId !== null;
    lignes.push({
      type: "REGLEMENT_CREDIT",
      id: `reglement-${r.id}`,
      at: r.createdAt,
      saleId: r.saleId,
      receiptNumber: r.receiptNumber,
      cliente: r.cliente,
      method: r.method,
      amount: fromMillimes(toMillimes(r.amount)),
      par: r.par,
      effetTiroir: compte ? fromMillimes(toMillimes(r.amount)) : ZERO,
      sessionId: compte ? r.cashDrawerSessionId : null,
    });
  }

  for (const r of args.remboursements) {
    if (!dansPeriode(r.createdAt, de, a)) continue;
    // Un remboursement en especes tiroir ferme ne touche aucune session :
    // `computeSummary` l'ignore aussi. Effet nul, pour rester d'accord avec
    // l'attendu.
    const session = estEspeces(r.method) ? sessionContenant(r.createdAt, sessions) : null;
    lignes.push({
      type: "REMBOURSEMENT",
      id: `remboursement-${r.id}`,
      at: r.createdAt,
      saleId: r.saleId,
      receiptNumber: r.receiptNumber,
      method: r.method,
      amount: fromMillimes(toMillimes(r.amount)),
      par: r.par,
      effetTiroir: session ? fromMillimes(-toMillimes(r.amount)) : ZERO,
      sessionId: session?.id ?? null,
    });
  }

  for (const d of args.depenses) {
    if (!dansPeriode(d.createdAt, de, a)) continue;
    lignes.push({
      type: "SORTIE",
      id: `sortie-${d.id}`,
      at: d.createdAt,
      categorie: d.categorie,
      motif: d.motif,
      amount: fromMillimes(toMillimes(d.amount)),
      par: d.par,
      effetTiroir: fromMillimes(-toMillimes(d.amount)),
      sessionId: d.sessionId,
    });
  }

  for (const s of sessions) {
    // Une session qui chevauche minuit a son ouverture un jour et sa cloture
    // le lendemain : chacune se place a son heure reelle, ou n'apparait pas
    // si elle tombe hors de la periode.
    if (dansPeriode(s.openedAt, de, a)) {
      lignes.push({
        type: "OUVERTURE",
        id: `ouverture-${s.id}`,
        at: s.openedAt,
        fond: fromMillimes(toMillimes(s.openingFloat)),
        par: s.ouvertePar,
        effetTiroir: fromMillimes(toMillimes(s.openingFloat)),
        sessionId: s.id,
      });
    }
    if (s.closedAt && dansPeriode(s.closedAt, de, a)) {
      lignes.push({
        type: "CLOTURE",
        id: `cloture-${s.id}`,
        at: s.closedAt,
        compte: s.closingCount === null ? null : fromMillimes(toMillimes(s.closingCount)),
        ecart: s.variance === null ? null : fromMillimes(toMillimes(s.variance)),
        // La cloture constate, elle ne deplace pas d'argent.
        effetTiroir: ZERO,
        sessionId: s.id,
      });
    }
  }

  return lignes.sort((x, y) => y.at.getTime() - x.at.getTime() || RANG[x.type] - RANG[y.type]);
}

/**
 * Ce que le journal dit qu'il doit y avoir dans le tiroir d'une session :
 * la somme des effets de ses lignes (fond d'ouverture compris). C'est le
 * chiffre que le test d'invariant compare a `expectedCash`.
 */
export function attenduSelonJournal(lignes: LigneJournal[], sessionId: string): string {
  let m = 0;
  for (const l of lignes) {
    if (l.sessionId === sessionId && l.effetTiroir !== null) m += toMillimes(l.effetTiroir);
  }
  return fromMillimes(m);
}

// ---------------------------------------------------------------------------
// Permission : sans `pos.cash_drawer`, aucune donnee de tiroir
// ---------------------------------------------------------------------------

const TYPES_MOUVEMENT_SEULS: TypeLigne[] = ["OUVERTURE", "CLOTURE", "SORTIE", "REMBOURSEMENT"];

/**
 * Retire tout ce qui revele le tiroir : les lignes de mouvement, et l'effet
 * de chaque vente. Applique COTE SERVEUR — masquer la colonne dans
 * l'interface ne protegerait rien.
 */
export function sansTiroir(lignes: LigneJournal[]): LigneJournal[] {
  return lignes
    .filter((l) => !TYPES_MOUVEMENT_SEULS.includes(l.type))
    .map((l) => ({ ...l, effetTiroir: null, sessionId: null }));
}

// ---------------------------------------------------------------------------
// Totaux de la periode
// ---------------------------------------------------------------------------

/** Ordre fixe des moyens, pour que la colonne ne saute pas d'un jour a l'autre. */
export const ORDRE_MOYENS = ["CASH", "CARD", "TRANSFER", "LOYALTY_POINTS", "OTHER", "CREDIT"] as const;

const LIBELLES_MOYEN: Record<string, string> = {
  CASH: "Espèces",
  CARD: "Carte",
  TRANSFER: "Virement",
  LOYALTY_POINTS: "Points",
  OTHER: "Autre",
  CREDIT: "Crédit",
};

export function libelleMoyen(method: string): string {
  return LIBELLES_MOYEN[method] ?? method;
}

function estRealisee(statut: string): boolean {
  return (STATUTS_VENTE_REALISEE as readonly string[]).includes(statut);
}

/**
 * `totalVentes` : le VENDU de la periode (STATUTS_VENTE_REALISEE — une vente
 * a credit compte en entier, une vente annulee jamais).
 *
 * `parMoyen` : comment ce vendu a ete regle LE JOUR DE LA VENTE, plus une
 * ligne « Credit » pour la part laissee a l'ardoise. La somme des lignes
 * egale donc `totalVentes` — un test le verrouille.
 *
 * `reglementsCredit` : l'argent recu sur des credits plus anciens. A part,
 * parce que le compter dans `parMoyen` gonflerait le vendu de la periode.
 */
export function totauxJournal(lignes: LigneJournal[]): {
  nombreVentes: number;
  totalVentes: string;
  parMoyen: { method: string; amount: string }[];
  reglementsCredit: string;
} {
  let totalM = 0;
  let nombre = 0;
  let reglementsM = 0;
  const parMoyenM = new Map<string, number>();
  const ajouter = (m: string, v: number) => parMoyenM.set(m, (parMoyenM.get(m) ?? 0) + v);

  for (const l of lignes) {
    if (l.type === "REGLEMENT_CREDIT") {
      reglementsM += toMillimes(l.amount);
      continue;
    }
    if (l.type !== "VENTE" || !estRealisee(l.statut)) continue;
    nombre += 1;
    totalM += toMillimes(l.total);
    for (const p of l.paiements) ajouter(p.method, toMillimes(p.amount));
    if (l.statut === "CREDIT") {
      const reste = toMillimes(l.total) - toMillimes(l.payeLeJour);
      if (reste > 0) ajouter("CREDIT", reste);
    }
  }

  const connus = ORDRE_MOYENS as readonly string[];
  const methodes = [
    ...connus.filter((m) => parMoyenM.has(m)),
    ...[...parMoyenM.keys()].filter((m) => !connus.includes(m)).sort(),
  ];
  return {
    nombreVentes: nombre,
    totalVentes: fromMillimes(totalM),
    parMoyen: methodes
      .filter((m) => (parMoyenM.get(m) ?? 0) !== 0)
      .map((m) => ({ method: m, amount: fromMillimes(parMoyenM.get(m) ?? 0) })),
    reglementsCredit: fromMillimes(reglementsM),
  };
}

// ---------------------------------------------------------------------------
// Filtres (puces) et regroupement par jour
// ---------------------------------------------------------------------------

export type FiltreJournal = "TOUT" | "MOUVEMENTS" | (typeof ORDRE_MOYENS)[number];

/** Ligne a fond teinte : un mouvement du tiroir, pas une vente. */
export function estMouvement(l: LigneJournal): boolean {
  if (l.type === "OUVERTURE" || l.type === "CLOTURE" || l.type === "SORTIE") return true;
  return l.type === "REMBOURSEMENT" && estEspeces(l.method);
}

export function correspondFiltre(l: LigneJournal, filtre: FiltreJournal): boolean {
  if (filtre === "TOUT") return true;
  if (filtre === "MOUVEMENTS") return estMouvement(l);
  if (filtre === "CREDIT") {
    return (l.type === "VENTE" && l.statut === "CREDIT") || l.type === "REGLEMENT_CREDIT";
  }
  switch (l.type) {
    case "VENTE":
      return l.paiements.some((p) => p.method === filtre);
    case "REGLEMENT_CREDIT":
    case "REMBOURSEMENT":
      return l.method === filtre;
    default:
      return false;
  }
}

/**
 * Les puces a afficher : « Tout », puis un moyen de paiement seulement s'il
 * est REELLEMENT present dans la periode, puis « Mouvements du tiroir » si
 * l'appelant voit le tiroir et qu'il y en a.
 */
export function pucesJournal(
  lignes: LigneJournal[],
  avecTiroir: boolean,
): { filtre: FiltreJournal; libelle: string; nombre: number }[] {
  const puces: { filtre: FiltreJournal; libelle: string; nombre: number }[] = [
    { filtre: "TOUT", libelle: "Tout", nombre: lignes.length },
  ];
  for (const m of ORDRE_MOYENS) {
    const n = lignes.filter((l) => correspondFiltre(l, m)).length;
    if (n > 0) puces.push({ filtre: m, libelle: libelleMoyen(m), nombre: n });
  }
  if (avecTiroir) {
    const n = lignes.filter(estMouvement).length;
    if (n > 0) puces.push({ filtre: "MOUVEMENTS", libelle: "Mouvements du tiroir", nombre: n });
  }
  return puces;
}

/** Regroupe par jour de calendrier a Tunis, en gardant l'ordre recu. */
export function grouperParJour(lignes: LigneJournal[]): { jour: string; lignes: LigneJournal[] }[] {
  const groupes: { jour: string; lignes: LigneJournal[] }[] = [];
  for (const l of lignes) {
    const jour = jourTunis(l.at);
    const dernier = groupes[groupes.length - 1];
    if (dernier && dernier.jour === jour) dernier.lignes.push(l);
    else groupes.push({ jour, lignes: [l] });
  }
  return groupes;
}

/** « + 45,000 DT », « − 30,000 DT », ou « — » pour un effet nul. */
export function formatEffet(effet: string | null): string {
  if (effet === null) return "—";
  const m = toMillimes(effet);
  if (m === 0) return "—";
  const abs = Math.abs(m);
  const texte = `${Math.floor(abs / 1000)},${String(abs % 1000).padStart(3, "0")} DT`;
  return m > 0 ? `+ ${texte}` : `− ${texte}`;
}
