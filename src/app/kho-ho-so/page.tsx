import type { Metadata } from "next";
import { AppShell } from "@/components/AppShell";
import { VaultPanelScreen } from "@/components/screens/PanelScreens";

export const metadata: Metadata = { title: "Kho hồ sơ · Nobitax" };

export default function VaultPage() {
  return (
    <AppShell guard="full">
      <VaultPanelScreen />
    </AppShell>
  );
}
