import type { Metadata } from "next";
import { AppShell } from "@/components/AppShell";
import { ProfileScreen } from "@/components/screens/ProfileScreen";

export const metadata: Metadata = { title: "Tài khoản · Nobitax" };

export default function ProfilePage() {
  return (
    <AppShell guard="session">
      <ProfileScreen />
    </AppShell>
  );
}
