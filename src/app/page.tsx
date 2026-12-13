import { AppShell } from "@/components/AppShell";
import { EntryFlow } from "@/components/screens/EntryFlow";

export default function HomePage() {
  return (
    <AppShell guard="none">
      <EntryFlow />
    </AppShell>
  );
}
