import type { Metadata } from "next";
import { Suspense } from "react";
import { AppShell } from "@/components/AppShell";
import { LoginScreen } from "@/components/screens/LoginScreen";

export const metadata: Metadata = {
  title: "Đăng nhập · Nobitax",
  alternates: { canonical: "/login" },
  robots: { index: false, follow: true },
};

export default function LoginPage() {
  return (
    <AppShell guard="none">
      <Suspense fallback={null}>
        <LoginScreen />
      </Suspense>
    </AppShell>
  );
}
