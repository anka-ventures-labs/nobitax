import type { Metadata } from "next";
import { AppShell } from "@/components/AppShell";
import { OfferCatalogScreen } from "@/components/screens/OfferCatalogScreen";

export const metadata: Metadata = { title: "Gói hồ sơ & tin nhắn · Nobitax" };

export default function OffersPage() {
  return (
    <AppShell guard="full">
      <OfferCatalogScreen />
    </AppShell>
  );
}
