import type { Metadata } from "next";
import { Suspense } from "react";
import { AppShell } from "@/components/AppShell";
import { AtumLinkScreen } from "@/components/screens/AtumLinkScreen";

export const metadata: Metadata = { title: "Liên kết Atum · Nobitax" };

/**
 * Native Atum v2 (`?attempt=…&claim_profile=atum.claims/2`) and legacy (`?claim=…`) link
 * confirmation. Signed-out visitors sign in inline and return to this exact URL, so no guard.
 */
export default function AtumLinkPage() {
  return (
    <AppShell guard="none">
      <Suspense>
        <AtumLinkScreen />
      </Suspense>
    </AppShell>
  );
}
