import { redirect } from "next/navigation";
import { CashDrawerHistoryClient } from "@/components/pos/cash-drawer-history-client";
import { getCurrentEmployee } from "@/lib/employee-session";
import { ModuleGate } from "@/components/module-gate";

export const metadata = { title: "Rapports Z — Salonista" };

/**
 * L'historique complet des sessions, qui vivait sur l'ancienne page Tiroir.
 * La page Ventes n'en montre que les trois derniers rapports Z.
 */
export default async function CashDrawerHistoryPage() {
  const employee = await getCurrentEmployee();
  if (!employee) redirect("/salon-pin");
  if (!employee.permissions["pos.cash_drawer"]) redirect("/pos/calendar");
  return (
    <ModuleGate module="POS" providerId={employee.providerId}>
      <CashDrawerHistoryClient />
    </ModuleGate>
  );
}
