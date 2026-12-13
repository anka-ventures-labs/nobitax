import type { Metadata } from "next";
import { AppShell } from "@/components/AppShell";
import { TopUpScreen } from "@/components/screens/TopUpScreen";

export const metadata: Metadata = { title: "Nạp tin nhắn · Nobitax" };

export default function TopUpPage() {
  return (
    <AppShell guard="full">
      <TopUpScreen />
    </AppShell>
  );
}
