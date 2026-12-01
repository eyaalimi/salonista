import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireModule } from "@/lib/modules";
import { requirePermission, toResponse } from "@/lib/employee-session";
import {
  construireJournal,
  sansTiroir,
  totauxJournal,
  type DepenseSource,
  type ReglementSource,
  type RemboursementSource,
  type SessionSource,
  type VenteSource,
} from "@/lib/journal-caisse";

/**
 * Le journal de l'ecran Ventes : ventes ET mouvements du tiroir d'une
 * periode, en une seule liste (voir journal-caisse.ts).
 *
 * Meme garde que `GET /api/pos/sales` (`bookings.view` + module POS), dont
 * elle reprend la requete. Les donnees du TIROIR — sessions, depenses,
 * remboursements, effet de chaque vente — ne partent qu'avec
 * `pos.cash_drawer`, et le tri se fait ICI : masquer une colonne dans le
 * navigateur ne protegerait rien.
 *
 * L'etat ACTUEL du tiroir (bandeau) n'est pas renvoye ici : il vient de
 * `/api/pos/cash-drawer/current`, deja interroge par la barre du haut et
 * partage par `DrawerStateProvider`. Le renvoyer aussi donnerait deux
 * attendus en caisse qui peuvent diverger de quelques secondes.
 */

/** Plafond de ventes par appel. 100 auparavant : trop court pour « 7 jours ». */
const LIMITE_VENTES = 500;
/** Au-dela, la periode est refusee : un mois couvre tous les usages d'ecran. */
const PERIODE_MAX_JOURS = 62;

function nomCliente(c: { firstName: string | null; lastName: string | null; phone: string } | null): string | null {
  if (!c) return null;
  return [c.firstName, c.lastName].filter(Boolean).join(" ") || c.phone;
}

export async function GET(req: NextRequest) {
  let employee;
  try {
    employee = await requirePermission("bookings.view");
  } catch (err) {
    const r = toResponse(err);
    if (r) return r;
    throw err;
  }
  try {
    await requireModule(employee.providerId, "POS");
  } catch {
    return Response.json({ error: "Module POS non activé" }, { status: 403 });
  }

  const params = req.nextUrl.searchParams;
  const de = new Date(params.get("from") ?? "");
  const a = new Date(params.get("to") ?? "");
  if (Number.isNaN(de.getTime()) || Number.isNaN(a.getTime()) || de > a) {
    return Response.json({ error: "Période invalide" }, { status: 400 });
  }
  if (a.getTime() - de.getTime() > PERIODE_MAX_JOURS * 86_400_000) {
    return Response.json({ error: `Période limitée à ${PERIODE_MAX_JOURS} jours` }, { status: 400 });
  }

  const providerId = employee.providerId;
  const voitTiroir = !!employee.permissions["pos.cash_drawer"];

  // --- Ventes (toujours) ----------------------------------------------------
  // Filtre sur `createdAt` (index providerId/status/createdAt) ; la caisse
  // pose `closedAt` a la meme valeur, et c'est `closedAt` qui date la ligne,
  // comme dans le rapport Z.
  const [ventesBrutes, reglementsBruts] = await Promise.all([
    prisma.sale.findMany({
      where: { providerId, createdAt: { gte: de, lte: a } },
      orderBy: { createdAt: "desc" },
      take: LIMITE_VENTES + 1,
      select: {
        id: true,
        receiptNumber: true,
        status: true,
        total: true,
        amountDue: true,
        createdAt: true,
        closedAt: true,
        customer: { select: { firstName: true, lastName: true, phone: true } },
        items: { select: { nameSnapshot: true, quantity: true } },
        payments: {
          where: { isCreditSettlement: false },
          select: {
            id: true,
            method: true,
            amount: true,
            cashDrawerSessionId: true,
            isCreditSettlement: true,
            createdAt: true,
          },
        },
      },
    }),
    // Reglements de credit : dates du jour ou l'argent est RECU, quelle que
    // soit la date de la vente d'origine.
    prisma.payment.findMany({
      where: { isCreditSettlement: true, createdAt: { gte: de, lte: a }, sale: { providerId } },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        saleId: true,
        method: true,
        amount: true,
        cashDrawerSessionId: true,
        isCreditSettlement: true,
        createdAt: true,
        receivedByEmployee: { select: { displayName: true } },
        sale: {
          select: {
            receiptNumber: true,
            customer: { select: { firstName: true, lastName: true, phone: true } },
          },
        },
      },
    }),
  ]);

  const tronque = ventesBrutes.length > LIMITE_VENTES;
  const ventes: VenteSource[] = ventesBrutes.slice(0, LIMITE_VENTES).map((v) => ({
    id: v.id,
    receiptNumber: v.receiptNumber,
    status: v.status,
    total: String(v.total),
    amountDue: String(v.amountDue),
    date: v.closedAt ?? v.createdAt,
    cliente: nomCliente(v.customer),
    resume: v.items.map((i) => (i.quantity > 1 ? `${i.nameSnapshot} ×${i.quantity}` : i.nameSnapshot)).join(", "),
    paiements: v.payments.map((p) => ({ ...p, saleId: v.id, amount: String(p.amount) })),
  }));
  const reglements: ReglementSource[] = reglementsBruts.map((p) => ({
    id: p.id,
    saleId: p.saleId,
    method: p.method,
    amount: String(p.amount),
    cashDrawerSessionId: p.cashDrawerSessionId,
    isCreditSettlement: true,
    createdAt: p.createdAt,
    receiptNumber: p.sale.receiptNumber,
    cliente: nomCliente(p.sale.customer),
    par: p.receivedByEmployee?.displayName ?? null,
  }));

  // --- Tiroir (avec `pos.cash_drawer` seulement) ----------------------------
  let sessions: SessionSource[] = [];
  let depenses: DepenseSource[] = [];
  let remboursements: RemboursementSource[] = [];
  let derniersZ: {
    id: string;
    openedAt: Date;
    closedAt: Date | null;
    variance: string | null;
  }[] = [];

  if (voitTiroir) {
    const [sessionsBrutes, depensesBrutes, remboursementsBruts, zBruts] = await Promise.all([
      // Sessions qui CHEVAUCHENT la periode : une session ouverte la veille
      // et fermee apres minuit doit pouvoir porter un remboursement du jour.
      prisma.cashDrawerSession.findMany({
        where: {
          providerId,
          openedAt: { lte: a },
          OR: [{ closedAt: null }, { closedAt: { gte: de } }],
        },
        orderBy: { openedAt: "desc" },
        take: 100,
        select: {
          id: true,
          openedAt: true,
          closedAt: true,
          openingFloat: true,
          closingCount: true,
          variance: true,
          employee: { select: { displayName: true } },
        },
      }),
      prisma.cashDrawerExpense.findMany({
        where: { cashDrawerSession: { providerId }, createdAt: { gte: de, lte: a } },
        select: {
          id: true,
          cashDrawerSessionId: true,
          amount: true,
          category: true,
          reason: true,
          createdAt: true,
          employee: { select: { displayName: true } },
        },
      }),
      prisma.refund.findMany({
        where: { sale: { providerId }, createdAt: { gte: de, lte: a } },
        select: {
          id: true,
          saleId: true,
          refundMethod: true,
          totalAmount: true,
          createdAt: true,
          sale: { select: { receiptNumber: true } },
          employee: { select: { displayName: true } },
        },
      }),
      prisma.cashDrawerSession.findMany({
        where: { providerId, status: { not: "OPEN" } },
        orderBy: { closedAt: "desc" },
        take: 3,
        select: { id: true, openedAt: true, closedAt: true, variance: true },
      }),
    ]);

    sessions = sessionsBrutes.map((s) => ({
      id: s.id,
      openedAt: s.openedAt,
      closedAt: s.closedAt,
      openingFloat: String(s.openingFloat),
      closingCount: s.closingCount === null ? null : String(s.closingCount),
      variance: s.variance === null ? null : String(s.variance),
      ouvertePar: s.employee.displayName,
    }));
    depenses = depensesBrutes.map((d) => ({
      id: d.id,
      sessionId: d.cashDrawerSessionId,
      amount: String(d.amount),
      categorie: d.category,
      motif: d.reason,
      par: d.employee.displayName,
      createdAt: d.createdAt,
    }));
    remboursements = remboursementsBruts.map((r) => ({
      id: r.id,
      saleId: r.saleId,
      receiptNumber: r.sale.receiptNumber,
      method: r.refundMethod,
      amount: String(r.totalAmount),
      createdAt: r.createdAt,
      par: r.employee.displayName,
    }));
    derniersZ = zBruts.map((z) => ({
      id: z.id,
      openedAt: z.openedAt,
      closedAt: z.closedAt,
      variance: z.variance === null ? null : String(z.variance),
    }));
  }

  const complet = construireJournal({ ventes, reglements, remboursements, depenses, sessions, de, a });
  const lignes = voitTiroir ? complet : sansTiroir(complet);

  return Response.json({
    lignes,
    totaux: totauxJournal(lignes),
    tronque,
    limite: LIMITE_VENTES,
    // `null` et non un objet vide : l'interface sait ainsi qu'elle ne doit
    // montrer ni bandeau, ni colonne « Effet tiroir ».
    tiroir: voitTiroir ? { derniersZ } : null,
  });
}
