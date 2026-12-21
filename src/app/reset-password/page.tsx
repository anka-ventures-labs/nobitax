import type { Metadata } from "next";
import { Suspense } from "react";
import { AppShell } from "@/components/AppShell";
import { ResetPasswordScreen } from "@/components/screens/ResetPasswordScreen";

export const metadata: Metadata = {
  title: "Đặt lại mật khẩu · Nobitax",
  robots: { index: false, follow: false },
};

export default function ResetPasswordPage() {
  return (
    <AppShell guard="none">
      <Suspense fallback={null}>
        <ResetPasswordScreen />
      </Suspense>
    </AppShell>
  );
}
