import type { Metadata } from "next";
import { AppShell } from "@/components/AppShell";
import { RiskPanelScreen } from "@/components/screens/PanelScreens";

export const metadata: Metadata = { title: "Kiểm tra rủi ro · Nobitax" };

export default function RiskPage() {
  return (
    <AppShell guard="full">
      <RiskPanelScreen />
    </AppShell>
  );
}
