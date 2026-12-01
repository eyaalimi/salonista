"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

/**
 * L'etat du tiroir, UNE SEULE FOIS pour toute la caisse.
 *
 * Trois endroits l'affichent : l'indicateur de la barre du haut, le point
 * vert du rail sur « Ventes », et le bandeau de la page Ventes. Chacun
 * interrogeait — ou aurait interroge — `/api/pos/cash-drawer/current` de son
 * cote : trois appels toutes les minutes, et trois etats qui pouvaient se
 * contredire quelques secondes apres une ouverture. Ici un seul appel, et
 * `refresh()` apres chaque geste (ouvrir, sortie d'argent, cloturer) met les
 * trois a jour d'un coup.
 *
 * Les chiffres viennent de `computeSummary`, cote serveur. Rien n'est
 * recalcule dans le navigateur.
 */

export type ResumeTiroir = {
  sessionId: string;
  openingFloat: string;
  cashSalesCount: number;
  cashSalesTotal: string;
  cardSalesTotal: string;
  tipsTotal: string;
  cashRefundsCount: number;
  cashRefundsTotal: string;
  /** Deja soustrait de `expectedCash` par le serveur. */
  expensesTotal: string;
  expectedCash: string;
};

export type SessionTiroir = {
  id: string;
  status: string;
  openedAt: string;
  openingFloat?: string;
  employee?: { displayName: string };
};

type EtatTiroir = {
  /** false tant que le premier appel n'a pas repondu. */
  charge: boolean;
  session: SessionTiroir | null;
  resume: ResumeTiroir | null;
  ouvert: boolean;
  refresh: () => Promise<void>;
};

const Contexte = createContext<EtatTiroir | null>(null);

export function DrawerStateProvider({
  enabled,
  children,
}: {
  /** Module POS + `pos.cash_drawer` : sans eux, aucun appel. */
  enabled: boolean;
  children: React.ReactNode;
}) {
  const [charge, setCharge] = useState(false);
  const [session, setSession] = useState<SessionTiroir | null>(null);
  const [resume, setResume] = useState<ResumeTiroir | null>(null);

  const appliquer = useCallback((data: { session: SessionTiroir | null; summary?: ResumeTiroir | null }) => {
    setSession(data.session ?? null);
    setResume(data.summary ?? null);
    setCharge(true);
  }, []);

  const lire = useCallback(
    () =>
      fetch("/api/pos/cash-drawer/current", { cache: "no-store" }).then((res) =>
        res.ok ? (res.json() as Promise<{ session: SessionTiroir | null; summary?: ResumeTiroir | null }>) : null,
      ),
    [],
  );

  const refresh = useCallback(async () => {
    try {
      const data = await lire();
      if (data) appliquer(data);
    } catch {
      // Hors ligne : on garde le dernier etat connu.
    }
  }, [lire, appliquer]);

  useEffect(() => {
    if (!enabled) return;
    // Mise a jour dans la promesse seulement : pas de setState synchrone dans
    // l'effet (regle du compilateur React 19).
    let actif = true;
    const charger = () =>
      lire()
        .then((data) => {
          if (actif && data) appliquer(data);
        })
        .catch(() => {});
    charger();
    const t = setInterval(charger, 60_000);
    return () => {
      actif = false;
      clearInterval(t);
    };
  }, [enabled, lire, appliquer]);

  const valeur = useMemo<EtatTiroir>(
    () => ({ charge, session, resume, ouvert: session?.status === "OPEN", refresh }),
    [charge, session, resume, refresh],
  );

  return <Contexte.Provider value={valeur}>{children}</Contexte.Provider>;
}

const HORS_FOURNISSEUR: EtatTiroir = {
  charge: false,
  session: null,
  resume: null,
  ouvert: false,
  refresh: async () => {},
};

export function useDrawerState(): EtatTiroir {
  return useContext(Contexte) ?? HORS_FOURNISSEUR;
}
