import type { Metadata } from "next";
import { AppShell } from "@/components/AppShell";
import { PolicyIndex } from "@/components/screens/PolicyReader";

export const metadata: Metadata = { title: "Chính sách · Nobitax" };

export default function PoliciesPage() {
  return (
    <AppShell guard="none">
      <PolicyIndex />
    </AppShell>
  );
}
