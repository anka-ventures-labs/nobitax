import type { Metadata } from "next";
import { AppShell } from "@/components/AppShell";
import { ChatScreen } from "@/components/screens/ChatScreen";

export const metadata: Metadata = { title: "Trò chuyện với Nobi · Nobitax" };

export default function ChatPage() {
  return (
    <AppShell variant="chat" guard="full">
      <ChatScreen />
    </AppShell>
  );
}
