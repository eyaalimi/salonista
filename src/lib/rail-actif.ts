/**
 * Quelle entree du rail est active pour cette adresse ? UNE seule.
 *
 * L'ancien calcul testait chaque entree isolement (« l'adresse commence par
 * son href ») : « Caisse » (`/pos`) etait donc active sur TOUTES les pages de
 * la caisse, en meme temps que l'entree reelle — deux pastilles vertes sur
 * `/pos/promos`. On garde ici la correspondance la plus PRECISE : le prefixe
 * le plus long l'emporte.
 *
 * `aussi` : des prefixes supplementaires qui menent a la meme entree. Les
 * pages de session du tiroir (`/pos/cash-drawer/…`) relevent de « Ventes »
 * depuis la fusion des deux ecrans.
 */
export type EntreeRail = { href: string; aussi?: readonly string[] };

function correspond(pathname: string, prefixe: string): boolean {
  return pathname === prefixe || pathname.startsWith(prefixe + "/");
}

export function hrefActif(pathname: string, entrees: readonly EntreeRail[]): string | null {
  let meilleur: { href: string; longueur: number } | null = null;
  for (const e of entrees) {
    for (const p of [e.href, ...(e.aussi ?? [])]) {
      if (correspond(pathname, p) && (!meilleur || p.length > meilleur.longueur)) {
        meilleur = { href: e.href, longueur: p.length };
      }
    }
  }
  return meilleur?.href ?? null;
}
