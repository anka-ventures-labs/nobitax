import type { Metadata } from "next";
import { AppShell } from "@/components/AppShell";
import { PrivacyScreen } from "@/components/screens/PrivacyScreen";

export const metadata: Metadata = { title: "Quyền riêng tư & Dữ liệu · Nobitax" };

/** Privacy rights stay reachable without baseline or document consent (I1.4-4 / F1.4-02). */
export default function PrivacyPage() {
  return (
    <AppShell guard="session">
      <PrivacyScreen />
    </AppShell>
  );
}
