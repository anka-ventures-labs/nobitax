import type { Metadata } from "next";
import { Suspense } from "react";
import { AppShell } from "@/components/AppShell";
import { AtumLinkDoneScreen } from "@/components/screens/AtumLinkDoneScreen";

export const metadata: Metadata = { title: "Hoàn tất liên kết Atum · Nobitax" };

/** Atum `return_uri` landing: reads Nobitax's own link state, so no redirect guard. */
export default function AtumLinkDonePage() {
  return (
    <AppShell guard="none">
      <Suspense>
        <AtumLinkDoneScreen />
      </Suspense>
    </AppShell>
  );
}
