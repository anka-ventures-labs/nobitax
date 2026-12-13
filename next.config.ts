import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  transpilePackages: [
    "@anka-ventures/expert-runtime",
    "@anka-ventures/expert-consent",
    "@anka-ventures/expert-memory",
    "@anka-ventures/expert-atum",
    "@anka-ventures/expert-workflows",
    "@anka-ventures/expert-commerce",
  ],
};

export default nextConfig;
