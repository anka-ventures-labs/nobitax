import { AppShell } from "@/components/AppShell";
import { AdminConsoleScreen } from "@/components/screens/AdminConsoleScreen";

export default function AdminConsolePage() {
  return (
    <AppShell guard="session">
      <AdminConsoleScreen />
    </AppShell>
  );
}
