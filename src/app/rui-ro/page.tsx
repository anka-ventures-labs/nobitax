import type { Metadata } from "next";
import { AppShell } from "@/components/AppShell";
import { RiskScreen } from "@/components/screens/RiskScreen";

export const metadata: Metadata = { title: "Đèn giao thông rủi ro · Nobitax" };

export default function RiskPage() {
  return (
    <AppShell guard="full">
      <RiskScreen />
    </AppShell>
  );
}
