import type { NextConfig } from "next";

import { ATUM_PANEL_ORIGINS } from "./src/lib/atum/panel-origins";

export const ATUM_EMBEDDED_FRAME_ANCESTORS_CSP =
  `frame-ancestors 'self' ${ATUM_PANEL_ORIGINS.join(" ")}`;

const EMBEDDED_PANEL_ROUTE_SOURCES = [
  "/chat",
  "/chat/:path+",
  "/kho-ho-so",
  "/kho-ho-so/:path+",
  "/rui-ro",
  "/rui-ro/:path+",
  "/profile",
  "/profile/:path+",
] as const;

const nextConfig: NextConfig = {
  reactStrictMode: true,
  experimental: {
    optimizePackageImports: [
      "@anka-ventures/expert-react",
      "@nobitax/tax-engine",
      "@nobitax/legal-core",
      "zod",
    ],
  },
  transpilePackages: [
    "@anka-ventures/expert-runtime",
    "@anka-ventures/expert-consent",
    "@anka-ventures/expert-memory",
    "@anka-ventures/expert-atum",
    "@anka-ventures/expert-workflows",
    "@anka-ventures/expert-commerce",
  ],
  async headers() {
    return [
      ...EMBEDDED_PANEL_ROUTE_SOURCES.map((source) => ({
        source,
        headers: [
          {
            key: "Content-Security-Policy",
            value: ATUM_EMBEDDED_FRAME_ANCESTORS_CSP,
          },
        ],
      })),
      {
        source: "/atum/:path*",
        headers: [
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'",
          },
          {
            key: "Cache-Control",
            value: "private, no-store",
          },
        ],
      },
      {
        source: "/atum/launch/panel",
        headers: [
          { key: "Content-Security-Policy", value: ATUM_EMBEDDED_FRAME_ANCESTORS_CSP },
        ],
      },
    ];
  },
};

export default nextConfig;
