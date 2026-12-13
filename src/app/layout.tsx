import type { Metadata, Viewport } from "next";
import { Be_Vietnam_Pro, Literata } from "next/font/google";
import "./globals.css";

const beVietnamPro = Be_Vietnam_Pro({
  subsets: ["vietnamese", "latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-be-vietnam-pro",
  display: "swap",
});

const literata = Literata({
  subsets: ["vietnamese", "latin"],
  weight: ["500", "600", "700"],
  variable: "--font-literata",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Nobitax — Trợ lý tra cứu & chuẩn bị hồ sơ thuế 2026",
  description:
    "Nobi giúp bạn tra cứu luật thuế Việt Nam 2026, rà soát rủi ro và chuẩn bị hồ sơ thuế HKD & TNCN.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#fbf8f0",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="vi"
      className={`${beVietnamPro.variable} ${literata.variable}`}
    >
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
