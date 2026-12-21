import type { Metadata } from "next";
import { Suspense } from "react";
import { cookies } from "next/headers";
import { AppShell } from "@/components/AppShell";
import { EntryFlow } from "@/components/screens/EntryFlow";
import { SESSION_COOKIE_NAME } from "@/lib/auth/session";

const TITLE = "Nobitax — Trợ lý tra cứu thuế HKD & TNCN 2026, trích dẫn đúng Điều, Khoản";
const DESCRIPTION =
  "Hỏi Nobi về thuế hộ kinh doanh và thuế thu nhập cá nhân 2026: câu trả lời có căn cứ pháp lý, rà soát rủi ro 14 hạng mục và bộ hồ sơ khai thuế sẵn sàng đối chiếu.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/" },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: "/",
    siteName: "Nobitax",
    locale: "vi_VN",
    type: "website",
  },
};

/**
 * `/` — public landing for anonymous visitors, progressive entry flow (consent → onboarding →
 * `/chat`) for signed-in ones. Reading the cookie makes this route dynamic, so a visitor with no
 * session cookie gets the landing page in the server HTML instead of a loading spinner. Cookie
 * presence is only a hint; the client still resolves the real session (an expired cookie falls
 * back to the landing page).
 */
export default async function HomePage() {
  const jar = await cookies();
  const hasSessionCookie =
    jar.has(SESSION_COOKIE_NAME) ||
    jar.has("better-auth.session_token") ||
    jar.has("__Secure-better-auth.session_token");
  return (
    <AppShell guard="none">
      <Suspense fallback={null}>
        <EntryFlow hasSessionCookie={hasSessionCookie} />
      </Suspense>
    </AppShell>
  );
}
