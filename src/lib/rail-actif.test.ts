import { describe, expect, it } from "vitest";
import { hrefActif, type EntreeRail } from "./rail-actif";

const RAIL: EntreeRail[] = [
  { href: "/pos/analytics" },
  { href: "/pos" },
  { href: "/pos/calendar" },
  { href: "/pos/sales", aussi: ["/pos/cash-drawer"] },
  { href: "/pos/credits" },
  { href: "/pos/promos" },
  { href: "/pos/settings" },
];

describe("hrefActif", () => {
  it("la caisse n'est active que sur la caisse", () => {
    expect(hrefActif("/pos", RAIL)).toBe("/pos");
    expect(hrefActif("/pos/promos", RAIL)).toBe("/pos/promos");
  });

  it("Ventes reste active sur le detail d'une vente", () => {
    expect(hrefActif("/pos/sales/abc", RAIL)).toBe("/pos/sales");
  });

  it("les pages de session du tiroir relevent de Ventes", () => {
    expect(hrefActif("/pos/cash-drawer/s1", RAIL)).toBe("/pos/sales");
    expect(hrefActif("/pos/cash-drawer/s1/rapport", RAIL)).toBe("/pos/sales");
    expect(hrefActif("/pos/cash-drawer/historique", RAIL)).toBe("/pos/sales");
  });

  it("un prefixe n'est pas un debut de mot", () => {
    // « /pos/salesx » n'est pas « /pos/sales » : seule la caisse correspond.
    expect(hrefActif("/pos/salesx", RAIL)).toBe("/pos");
  });

  it("rien d'actif hors de la caisse", () => {
    expect(hrefActif("/login", RAIL)).toBeNull();
  });
});
