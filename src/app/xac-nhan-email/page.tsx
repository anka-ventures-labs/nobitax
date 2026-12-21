import type { Metadata } from "next";
import { Suspense } from "react";
import { AppShell } from "@/components/AppShell";
import { VerifyEmailScreen } from "@/components/screens/VerifyEmailScreen";

export const metadata: Metadata = {
  title: "Xác nhận email · Nobitax",
  robots: { index: false, follow: false },
};

export default function VerifyEmailPage() {
  return (
    <AppShell guard="none">
      <Suspense fallback={null}>
        <VerifyEmailScreen />
      </Suspense>
    </AppShell>
  );
}
