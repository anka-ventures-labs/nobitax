import type { Metadata } from "next";
import { AppShell } from "@/components/AppShell";
import { AtumLinkScreen } from "@/components/screens/AtumLinkScreen";

export const metadata: Metadata = { title: "Liên kết Atum · Nobitax" };

/** Signed-out visitors sign in inline and keep the same one-time claim, so no redirect guard. */
export default function AtumLinkPage() {
  return (
    <AppShell guard="none">
      <AtumLinkScreen />
    </AppShell>
  );
}
