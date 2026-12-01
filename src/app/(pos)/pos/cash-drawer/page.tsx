import { redirect } from "next/navigation";

/**
 * L'ancien ecran « Tiroir » est fusionne dans « Ventes » : le bandeau du haut
 * porte l'etat du tiroir, la liste ses mouvements. L'adresse est gardee pour
 * les favoris et les liens deja partages. Les pages de session
 * (`/pos/cash-drawer/[id]`, rapport Z, PDF) et l'historique restent en place.
 */
export default function CashDrawerPage() {
  redirect("/pos/sales");
}
