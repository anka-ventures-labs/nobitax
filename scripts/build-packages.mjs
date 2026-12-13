#!/usr/bin/env node
/**
 * Compile internal workspace packages (@nobitax/tax-engine, @nobitax/legal-core)
 * and sync compiled `dist/` into `node_modules/@nobitax/*` when installed via
 * `npm ci` (which copies `file:./packages/*` instead of symlinking).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const TSC_BIN = path.join(ROOT, "node_modules", ".bin", "tsc");

const PACKAGES = ["tax-engine", "legal-core"];

for (const pkg of PACKAGES) {
  const pkgRoot = path.join(ROOT, "packages", pkg);
  const srcDir = path.join(pkgRoot, "src");
  const entry = path.join(srcDir, "index.ts");
  const distDir = path.join(pkgRoot, "dist");

  execFileSync(
    TSC_BIN,
    [
      entry,
      "--outDir",
      distDir,
      "--rootDir",
      srcDir,
      "--declaration",
      "--module",
      "NodeNext",
      "--moduleResolution",
      "NodeNext",
      "--target",
      "ES2023",
      "--strict",
      "--skipLibCheck",
      "--esModuleInterop",
    ],
    { stdio: "inherit", cwd: ROOT },
  );

  const nmPkgDir = path.join(ROOT, "node_modules", "@nobitax", pkg);
  if (fs.existsSync(nmPkgDir)) {
    const stat = fs.lstatSync(nmPkgDir);
    if (!stat.isSymbolicLink()) {
      const nmDist = path.join(nmPkgDir, "dist");
      fs.cpSync(distDir, nmDist, { recursive: true, force: true });
    }
  }
}

// Clear Next.js webpack persistent cache so local @nobitax/* export updates are never stale.
const nextCacheDir = path.join(ROOT, ".next", "cache");
if (fs.existsSync(nextCacheDir)) {
  fs.rmSync(nextCacheDir, { recursive: true, force: true });
}
