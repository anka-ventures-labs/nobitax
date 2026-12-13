import type { Metadata } from "next";
import { AppShell } from "@/components/AppShell";
import { VaultScreen } from "@/components/screens/VaultScreen";

export const metadata: Metadata = { title: "Kho hồ sơ · Nobitax" };

export default function VaultPage() {
  return (
    <AppShell guard="full">
      <VaultScreen />
    </AppShell>
  );
}
