import { describe, expect, it } from "vitest";
import {
  attenduSelonJournal,
  construireJournal,
  correspondFiltre,
  estMouvement,
  formatEffet,
  grouperParJour,
  pucesJournal,
  sansTiroir,
  sessionContenant,
  totauxJournal,
  type DepenseSource,
  type LigneJournal,
  type PaiementSource,
  type ReglementSource,
  type RemboursementSource,
  type SessionSource,
  type VenteSource,
} from "./journal-caisse";
import { addMoney, subMoney } from "./money";

// ---------------------------------------------------------------------------
// Miroir de `computeSummary` (cash-drawer.ts), filtre pour filtre.
//
// `computeSummary` interroge Prisma : on ne peut pas l'appeler sans base. On
// reproduit donc ici ses trois clauses `where`, a l'identique, sur les memes
// donnees que celles donnees au journal :
//
//   payment.findMany({ where: { cashDrawerSessionId } })  → filtre CASH
//   refund.findMany({ where: { refundMethod: "CASH", createdAt: fenetre } })
//   cashDrawerExpense.aggregate({ where: { cashDrawerSessionId } })
//
// expectedCash = fond + especes - remboursements especes - depenses.
// Si `computeSummary` change, ce miroir doit changer avec lui.
// ---------------------------------------------------------------------------
function expectedCashCommeComputeSummary(
  session: SessionSource,
  donnees: {
    paiements: PaiementSource[];
    remboursements: RemboursementSource[];
    depenses: DepenseSource[];
  },
): string {
  const especes = donnees.paiements
    .filter((p) => p.cashDrawerSessionId === session.id && p.method === "CASH")
    .reduce((s, p) => addMoney(s, p.amount), "0.000");
  const remb = donnees.remboursements
    .filter(
      (r) =>
        r.method === "CASH" &&
        r.createdAt.getTime() >= session.openedAt.getTime() &&
        (session.closedAt === null || r.createdAt.getTime() <= session.closedAt.getTime()),
    )
    .reduce((s, r) => addMoney(s, r.amount), "0.000");
  const dep = donnees.depenses
    .filter((d) => d.sessionId === session.id)
    .reduce((s, d) => addMoney(s, d.amount), "0.000");
  return subMoney(subMoney(addMoney(session.openingFloat, especes), remb), dep);
}

// --- Fabriques --------------------------------------------------------------

const H = (iso: string) => new Date(iso);
let seq = 0;
const id = (p: string) => `${p}${++seq}`;

function session(over: Partial<SessionSource> & { openedAt: Date }): SessionSource {
  return {
    id: id("s"),
    closedAt: null,
    openingFloat: "100.000",
    closingCount: null,
    variance: null,
    ouvertePar: "Amira",
    ...over,
  };
}

function paiement(over: Partial<PaiementSource> & { saleId: string; method: string; amount: string }): PaiementSource {
  return {
    id: id("p"),
    cashDrawerSessionId: null,
    isCreditSettlement: false,
    createdAt: H("2026-12-01T10:00:00+01:00"),
    ...over,
  };
}

function vente(args: {
  at: Date;
  total: string;
  paiements: { method: string; amount: string; sessionId?: string | null }[];
  status?: string;
  amountDue?: string;
}): VenteSource {
  const saleId = id("v");
  return {
    id: saleId,
    receiptNumber: `R-${saleId}`,
    status: args.status ?? "PAID",
    total: args.total,
    amountDue: args.amountDue ?? "0.000",
    date: args.at,
    cliente: "Amira B.",
    resume: "Brushing",
    paiements: args.paiements.map((p) =>
      paiement({
        saleId,
        method: p.method,
        amount: p.amount,
        cashDrawerSessionId: p.sessionId ?? null,
        createdAt: args.at,
      }),
    ),
  };
}

function reglement(args: {
  saleId: string;
  at: Date;
  method: string;
  amount: string;
  sessionId: string | null;
}): ReglementSource {
  return {
    id: id("rg"),
    saleId: args.saleId,
    method: args.method,
    amount: args.amount,
    cashDrawerSessionId: args.sessionId,
    isCreditSettlement: true,
    createdAt: args.at,
    receiptNumber: `R-${args.saleId}`,
    cliente: "Amira B.",
    par: "Sana",
  };
}

function depense(sessionId: string, at: Date, amount: string): DepenseSource {
  return { id: id("d"), sessionId, amount, categorie: "LIVRAISON", motif: "Livreur", par: "Amira", createdAt: at };
}

function remboursement(saleId: string, at: Date, method: string, amount: string): RemboursementSource {
  return { id: id("rb"), saleId, receiptNumber: `R-${saleId}`, method, amount, createdAt: at, par: "Amira" };
}

const DE = H("2026-11-01T00:00:00+01:00");
const A = H("2026-12-31T23:59:59+01:00");

/** Tous les paiements vus par `computeSummary` : ceux des ventes + reglements. */
function tousPaiements(ventes: VenteSource[], reglements: ReglementSource[]): PaiementSource[] {
  return [...ventes.flatMap((v) => v.paiements), ...reglements];
}

function verifierInvariant(args: {
  ventes: VenteSource[];
  reglements?: ReglementSource[];
  remboursements?: RemboursementSource[];
  depenses?: DepenseSource[];
  sessions: SessionSource[];
}): LigneJournal[] {
  const reglements = args.reglements ?? [];
  const remboursements = args.remboursements ?? [];
  const depenses = args.depenses ?? [];
  const lignes = construireJournal({
    ventes: args.ventes,
    reglements,
    remboursements,
    depenses,
    sessions: args.sessions,
    de: DE,
    a: A,
  });
  for (const s of args.sessions) {
    const attendu = expectedCashCommeComputeSummary(s, {
      paiements: tousPaiements(args.ventes, reglements),
      remboursements,
      depenses,
    });
    expect(attenduSelonJournal(lignes, s.id), `session ${s.id}`).toBe(attendu);
  }
  return lignes;
}

// ---------------------------------------------------------------------------

describe("invariant : fond + effets = expectedCash de computeSummary", () => {
  it("scenario du jour : fond 100, especes 45, carte 120, especes 180, sortie 30 → 295", () => {
    const s = session({ openedAt: H("2026-12-01T09:02:00+01:00") });
    const v1 = vente({ at: H("2026-12-01T10:00:00+01:00"), total: "45.000", paiements: [{ method: "CASH", amount: "45.000", sessionId: s.id }] });
    const v2 = vente({ at: H("2026-12-01T11:00:00+01:00"), total: "120.000", paiements: [{ method: "CARD", amount: "120.000" }] });
    const v3 = vente({ at: H("2026-12-01T12:00:00+01:00"), total: "180.000", paiements: [{ method: "CASH", amount: "180.000", sessionId: s.id }] });
    const lignes = verifierInvariant({
      ventes: [v1, v2, v3],
      depenses: [depense(s.id, H("2026-12-01T13:00:00+01:00"), "30.000")],
      sessions: [s],
    });
    expect(attenduSelonJournal(lignes, s.id)).toBe("295.000");
    // Du plus recent au plus ancien.
    expect(lignes.map((l) => formatEffet(l.effetTiroir))).toEqual([
      "− 30,000 DT",
      "+ 180,000 DT",
      "—",
      "+ 45,000 DT",
      "+ 100,000 DT",
    ]);
  });

  it("paiement mixte : seule la part en especes compte", () => {
    const s = session({ openedAt: H("2026-12-01T09:00:00+01:00") });
    const v = vente({
      at: H("2026-12-01T10:00:00+01:00"),
      total: "50.000",
      paiements: [
        { method: "CASH", amount: "20.000", sessionId: s.id },
        { method: "CARD", amount: "30.000" },
      ],
    });
    const lignes = verifierInvariant({ ventes: [v], sessions: [s] });
    const ligne = lignes.find((l) => l.type === "VENTE")!;
    expect(ligne.effetTiroir).toBe("20.000");
    expect(lignes.filter((l) => l.type === "VENTE")).toHaveLength(1);
  });

  it("vente a credit avec acompte, puis reglement le lendemain : chaque argent a son jour", () => {
    const s1 = session({ openedAt: H("2026-12-01T09:00:00+01:00"), closedAt: H("2026-12-01T19:00:00+01:00") });
    const s2 = session({ openedAt: H("2026-12-02T09:00:00+01:00") });
    const v = vente({
      at: H("2026-12-01T10:00:00+01:00"),
      total: "80.000",
      status: "CREDIT",
      amountDue: "60.000",
      paiements: [{ method: "CASH", amount: "20.000", sessionId: s1.id }],
    });
    const rg = reglement({ saleId: v.id, at: H("2026-12-02T15:00:00+01:00"), method: "CASH", amount: "60.000", sessionId: s2.id });
    const lignes = verifierInvariant({ ventes: [v], reglements: [rg], sessions: [s1, s2] });

    const ligneVente = lignes.find((l) => l.type === "VENTE")!;
    expect(ligneVente.effetTiroir).toBe("20.000");
    if (ligneVente.type === "VENTE") {
      expect(ligneVente.payeLeJour).toBe("20.000");
      expect(ligneVente.resteDu).toBe("60.000");
    }
    const ligneReglement = lignes.find((l) => l.type === "REGLEMENT_CREDIT")!;
    expect(ligneReglement.effetTiroir).toBe("60.000");
    expect(ligneReglement.sessionId).toBe(s2.id);
    // Date du lendemain, pas celle de la vente d'origine.
    expect(grouperParJour(lignes).map((g) => g.jour)).toEqual(["2026-12-02", "2026-12-01"]);
  });

  it("remboursement en especes : effet negatif ; par carte : nul", () => {
    const s = session({ openedAt: H("2026-12-01T09:00:00+01:00") });
    const v = vente({ at: H("2026-12-01T10:00:00+01:00"), total: "40.000", paiements: [{ method: "CASH", amount: "40.000", sessionId: s.id }] });
    const lignes = verifierInvariant({
      ventes: [v],
      remboursements: [
        remboursement(v.id, H("2026-12-01T11:00:00+01:00"), "CASH", "15.000"),
        remboursement(v.id, H("2026-12-01T12:00:00+01:00"), "CARD", "5.000"),
      ],
      sessions: [s],
    });
    const rembs = lignes.filter((l) => l.type === "REMBOURSEMENT");
    expect(rembs.map((l) => l.effetTiroir)).toEqual(["0.000", "-15.000"]);
    expect(attenduSelonJournal(lignes, s.id)).toBe("125.000");
  });

  it("remboursement en especes tiroir ferme : effet nul, comme computeSummary", () => {
    const s = session({ openedAt: H("2026-12-01T09:00:00+01:00"), closedAt: H("2026-12-01T18:00:00+01:00") });
    const v = vente({ at: H("2026-12-01T10:00:00+01:00"), total: "40.000", paiements: [{ method: "CASH", amount: "40.000", sessionId: s.id }] });
    const lignes = verifierInvariant({
      ventes: [v],
      remboursements: [remboursement(v.id, H("2026-12-01T20:00:00+01:00"), "CASH", "15.000")],
      sessions: [s],
    });
    expect(lignes.find((l) => l.type === "REMBOURSEMENT")!.effetTiroir).toBe("0.000");
  });

  it("vente annulee : barree et hors des totaux, mais son effet reste celui que voit computeSummary", () => {
    // `computeSummary` lit la table Payment sans regarder le statut de la
    // vente. Afficher « — » ici casserait l'invariant : l'ecran dirait un
    // attendu different de celui de la cloture.
    const s = session({ openedAt: H("2026-12-01T09:00:00+01:00") });
    const v = vente({
      at: H("2026-12-01T10:00:00+01:00"),
      total: "30.000",
      status: "VOIDED",
      paiements: [{ method: "CASH", amount: "30.000", sessionId: s.id }],
    });
    const lignes = verifierInvariant({ ventes: [v], sessions: [s] });
    expect(totauxJournal(lignes).totalVentes).toBe("0.000");
    expect(totauxJournal(lignes).nombreVentes).toBe(0);
  });

  it("session sur deux jours : ouverture et cloture a leur heure reelle", () => {
    const s = session({
      openedAt: H("2026-12-01T20:00:00+01:00"),
      closedAt: H("2026-12-02T01:30:00+01:00"),
      closingCount: "150.000",
      variance: "0.000",
    });
    const v1 = vente({ at: H("2026-12-01T22:00:00+01:00"), total: "20.000", paiements: [{ method: "CASH", amount: "20.000", sessionId: s.id }] });
    const v2 = vente({ at: H("2026-12-02T00:30:00+01:00"), total: "30.000", paiements: [{ method: "CASH", amount: "30.000", sessionId: s.id }] });
    const lignes = verifierInvariant({ ventes: [v1, v2], sessions: [s] });
    const jours = grouperParJour(lignes);
    expect(jours.map((g) => [g.jour, g.lignes.map((l) => l.type)])).toEqual([
      ["2026-12-02", ["CLOTURE", "VENTE"]],
      ["2026-12-01", ["VENTE", "OUVERTURE"]],
    ]);

    // Vue « aujourd'hui » du 2 : l'ouverture de la veille n'apparait pas.
    const duJour = construireJournal({
      ventes: [v1, v2],
      reglements: [],
      remboursements: [],
      depenses: [],
      sessions: [s],
      de: H("2026-12-02T00:00:00+01:00"),
      a: H("2026-12-02T23:59:59+01:00"),
    });
    expect(duJour.map((l) => l.type)).toEqual(["CLOTURE", "VENTE"]);
  });

  it("deux sessions le meme jour : chacune retombe sur son attendu", () => {
    const s1 = session({ openedAt: H("2026-12-01T08:00:00+01:00"), closedAt: H("2026-12-01T13:00:00+01:00"), openingFloat: "50.000" });
    const s2 = session({ openedAt: H("2026-12-01T14:00:00+01:00"), openingFloat: "80.000" });
    const v1 = vente({ at: H("2026-12-01T09:00:00+01:00"), total: "25.000", paiements: [{ method: "CASH", amount: "25.000", sessionId: s1.id }] });
    const v2 = vente({ at: H("2026-12-01T15:00:00+01:00"), total: "35.000", paiements: [{ method: "CASH", amount: "35.000", sessionId: s2.id }] });
    const lignes = verifierInvariant({
      ventes: [v1, v2],
      remboursements: [
        remboursement(v1.id, H("2026-12-01T10:00:00+01:00"), "CASH", "5.000"),
        remboursement(v2.id, H("2026-12-01T16:00:00+01:00"), "CASH", "7.000"),
      ],
      depenses: [depense(s2.id, H("2026-12-01T17:00:00+01:00"), "10.000")],
      sessions: [s1, s2],
    });
    expect(attenduSelonJournal(lignes, s1.id)).toBe("70.000");
    expect(attenduSelonJournal(lignes, s2.id)).toBe("98.000");
  });

  it("pourboire paye en especes : deja dans le paiement, pas de double comptage", () => {
    // Le pourboire fait partie de `Sale.total`, donc du paiement : il entre
    // une seule fois dans le tiroir, par le paiement.
    const s = session({ openedAt: H("2026-12-01T09:00:00+01:00") });
    const v = vente({ at: H("2026-12-01T10:00:00+01:00"), total: "55.000", paiements: [{ method: "CASH", amount: "55.000", sessionId: s.id }] });
    const lignes = verifierInvariant({ ventes: [v], sessions: [s] });
    expect(attenduSelonJournal(lignes, s.id)).toBe("155.000");
  });

  it("vente synchronisee hors ligne : comptee dans la session ou elle a eu lieu", () => {
    const s1 = session({ openedAt: H("2026-12-01T09:00:00+01:00"), closedAt: H("2026-12-01T12:00:00+01:00") });
    const s2 = session({ openedAt: H("2026-12-01T13:00:00+01:00") });
    // Faite a 11 h hors ligne, synchronisee a 14 h : `pos-sale-create` la
    // rattache a la session ouverte A 11 H.
    const v = vente({ at: H("2026-12-01T11:00:00+01:00"), total: "40.000", paiements: [{ method: "CASH", amount: "40.000", sessionId: s1.id }] });
    const lignes = verifierInvariant({ ventes: [v], sessions: [s1, s2] });
    expect(attenduSelonJournal(lignes, s1.id)).toBe("140.000");
    expect(attenduSelonJournal(lignes, s2.id)).toBe("100.000");
  });
});

describe("construireJournal — cas limites", () => {
  it("periode sans aucune session : ventes par carte listees, effet nul", () => {
    const v = vente({ at: H("2026-12-01T10:00:00+01:00"), total: "60.000", paiements: [{ method: "CARD", amount: "60.000" }] });
    const lignes = construireJournal({ ventes: [v], reglements: [], remboursements: [], depenses: [], sessions: [], de: DE, a: A });
    expect(lignes).toHaveLength(1);
    expect(formatEffet(lignes[0].effetTiroir)).toBe("—");
  });

  it("exclut ce qui tombe hors de la periode", () => {
    const v = vente({ at: H("2026-10-15T10:00:00+01:00"), total: "60.000", paiements: [{ method: "CARD", amount: "60.000" }] });
    expect(construireJournal({ ventes: [v], reglements: [], remboursements: [], depenses: [], sessions: [], de: DE, a: A })).toEqual([]);
  });

  it("sessionContenant : bornes incluses, aucune hors fenetre", () => {
    const s = session({ openedAt: H("2026-12-01T09:00:00+01:00"), closedAt: H("2026-12-01T18:00:00+01:00") });
    expect(sessionContenant(H("2026-12-01T09:00:00+01:00"), [s])?.id).toBe(s.id);
    expect(sessionContenant(H("2026-12-01T18:00:00+01:00"), [s])?.id).toBe(s.id);
    expect(sessionContenant(H("2026-12-01T18:00:01+01:00"), [s])).toBeNull();
  });
});

describe("sansTiroir", () => {
  it("retire les mouvements et masque l'effet des ventes", () => {
    const s = session({ openedAt: H("2026-12-01T09:00:00+01:00") });
    const v = vente({ at: H("2026-12-01T10:00:00+01:00"), total: "45.000", paiements: [{ method: "CASH", amount: "45.000", sessionId: s.id }] });
    const lignes = construireJournal({
      ventes: [v],
      reglements: [],
      remboursements: [remboursement(v.id, H("2026-12-01T11:00:00+01:00"), "CASH", "5.000")],
      depenses: [depense(s.id, H("2026-12-01T12:00:00+01:00"), "10.000")],
      sessions: [s],
      de: DE,
      a: A,
    });
    const filtrees = sansTiroir(lignes);
    expect(filtrees.map((l) => l.type)).toEqual(["VENTE"]);
    expect(filtrees[0].effetTiroir).toBeNull();
    expect(filtrees[0].sessionId).toBeNull();
    expect(JSON.stringify(filtrees)).not.toContain(s.id);
  });
});

describe("totauxJournal", () => {
  it("par moyen + credit = total des ventes ; les reglements a part", () => {
    const v1 = vente({ at: H("2026-12-01T10:00:00+01:00"), total: "50.000", paiements: [{ method: "CASH", amount: "20.000" }, { method: "CARD", amount: "30.000" }] });
    const v2 = vente({ at: H("2026-12-01T11:00:00+01:00"), total: "80.000", status: "CREDIT", amountDue: "60.000", paiements: [{ method: "CASH", amount: "20.000" }] });
    const rg = reglement({ saleId: "ancienne", at: H("2026-12-01T12:00:00+01:00"), method: "CARD", amount: "25.000", sessionId: null });
    const lignes = construireJournal({ ventes: [v1, v2], reglements: [rg], remboursements: [], depenses: [], sessions: [], de: DE, a: A });
    const t = totauxJournal(lignes);
    expect(t.totalVentes).toBe("130.000");
    expect(t.nombreVentes).toBe(2);
    expect(t.parMoyen).toEqual([
      { method: "CASH", amount: "40.000" },
      { method: "CARD", amount: "30.000" },
      { method: "CREDIT", amount: "60.000" },
    ]);
    expect(addMoney(...t.parMoyen.map((m) => m.amount))).toBe(t.totalVentes);
    expect(t.reglementsCredit).toBe("25.000");
  });

  it("reste du calcule sur le jour de la vente, meme si le credit est solde depuis", () => {
    const v = vente({ at: H("2026-12-01T11:00:00+01:00"), total: "80.000", status: "CREDIT", amountDue: "0.000", paiements: [{ method: "CASH", amount: "20.000" }] });
    const lignes = construireJournal({ ventes: [v], reglements: [], remboursements: [], depenses: [], sessions: [], de: DE, a: A });
    expect(totauxJournal(lignes).parMoyen).toContainEqual({ method: "CREDIT", amount: "60.000" });
  });
});

describe("puces et filtres", () => {
  const s = session({ openedAt: H("2026-12-01T09:00:00+01:00") });
  const v1 = vente({ at: H("2026-12-01T10:00:00+01:00"), total: "50.000", paiements: [{ method: "CASH", amount: "20.000", sessionId: s.id }, { method: "CARD", amount: "30.000" }] });
  const v2 = vente({ at: H("2026-12-01T11:00:00+01:00"), total: "80.000", status: "CREDIT", amountDue: "80.000", paiements: [] });
  const lignes = construireJournal({
    ventes: [v1, v2],
    reglements: [],
    remboursements: [remboursement(v1.id, H("2026-12-01T12:00:00+01:00"), "CASH", "5.000")],
    depenses: [],
    sessions: [s],
    de: DE,
    a: A,
  });

  it("une puce par moyen reellement present, avec son nombre", () => {
    expect(pucesJournal(lignes, true)).toEqual([
      { filtre: "TOUT", libelle: "Tout", nombre: 4 },
      { filtre: "CASH", libelle: "Espèces", nombre: 2 },
      { filtre: "CARD", libelle: "Carte", nombre: 1 },
      { filtre: "CREDIT", libelle: "Crédit", nombre: 1 },
      { filtre: "MOUVEMENTS", libelle: "Mouvements du tiroir", nombre: 2 },
    ]);
  });

  it("pas de puce Mouvements sans le droit de voir le tiroir", () => {
    expect(pucesJournal(sansTiroir(lignes), false).map((p) => p.filtre)).toEqual(["TOUT", "CASH", "CARD", "CREDIT"]);
  });

  it("le remboursement en especes est un mouvement, l'ouverture aussi", () => {
    expect(lignes.filter(estMouvement).map((l) => l.type)).toEqual(["REMBOURSEMENT", "OUVERTURE"]);
    expect(lignes.filter((l) => correspondFiltre(l, "CREDIT")).map((l) => l.type)).toEqual(["VENTE"]);
  });
});

describe("formatEffet", () => {
  it("signe, virgule, et tiret pour zero ou inconnu", () => {
    expect(formatEffet("45.000")).toBe("+ 45,000 DT");
    expect(formatEffet("-30.500")).toBe("− 30,500 DT");
    expect(formatEffet("0.000")).toBe("—");
    expect(formatEffet(null)).toBe("—");
  });
});
