import type { Metadata } from "next";
import { AppShell } from "@/components/AppShell";
import { DeliverableDetailScreen } from "@/components/screens/DeliverableDetailScreen";

export const metadata: Metadata = { title: "Bộ hồ sơ · Nobitax" };

export default async function DeliverablePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <AppShell guard="full">
      <DeliverableDetailScreen id={id} />
    </AppShell>
  );
}
