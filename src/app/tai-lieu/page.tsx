import type { Metadata } from "next";
import { AppShell } from "@/components/AppShell";
import { UploadScreen } from "@/components/screens/UploadScreen";

export const metadata: Metadata = { title: "Tải chứng từ · Nobitax" };

export default function UploadPage() {
  return (
    <AppShell guard="full">
      <UploadScreen />
    </AppShell>
  );
}
