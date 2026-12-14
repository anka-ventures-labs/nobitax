#!/usr/bin/env node
/**
 * CI Guard (C1 / TA-3 / TA-12):
 * 1. Forbids hardcoded tax rates, thresholds, or synthetic day-count literals inside
 *    `src/lib/deliverables/**`, `src/lib/nobi/visual-guides.ts`, and `worker/renderers/**`.
 * 2. Forbids the banned phrase "Đèn Giao Thông" across `src/**`, `worker/**`,
 *    `public/samples/**`, and `docs/design/nobi-copy-pack.md`.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

function walkFiles(dirPath, exts) {
  const out = [];
  let entries;
  try {
    entries = readdirSync(dirPath);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (name === "node_modules" || name === ".venv" || name === "__pycache__" || name === ".next") {
      continue;
    }
    const full = path.join(dirPath, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkFiles(full, exts));
    } else if (exts.some((e) => full.endsWith(e))) {
      out.push(full);
    }
  }
  return out;
}

const failures = [];

// 1. Check for hardcoded tax-calculation arithmetic literals in deliverables, visual-guides, and renderers
const taxLiteralTargets = [
  ...walkFiles(path.join(repoRoot, "src/lib/deliverables"), [".ts"]),
  path.join(repoRoot, "src/lib/nobi/visual-guides.ts"),
  ...walkFiles(path.join(repoRoot, "worker/renderers"), [".py"]),
];

const TAX_LITERAL_PATTERNS = [
  { name: "hardcoded 0.03 VAT rate", re: /\*\s*0\.03\b|vatRate\s*=\s*0\.03\b/ },
  { name: "hardcoded 0.015 PIT rate", re: /\*\s*0\.015\b|pitRate\s*=\s*0\.015\b/ },
  { name: "hardcoded 0.0003 daily interest literal", re: /\*\s*0\.0003\b|daily_interest_rate.*0\.0003/ },
  { name: "hardcoded * 0.7 relief shortcut", re: /\*\s*0\.7\b/ },
  { name: "hardcoded rescueDaysLate = 45", re: /rescueDaysLate\s*=\s*.*45\b|days_late.*=\s*45\b/ },
];

for (const file of taxLiteralTargets) {
  const rel = path.relative(repoRoot, file);
  const lines = readFileSync(file, "utf8").split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim().startsWith("//") || line.trim().startsWith("#") || line.trim().startsWith("*")) {
      continue;
    }
    for (const pat of TAX_LITERAL_PATTERNS) {
      if (pat.re.test(line)) {
        failures.push(`${rel}:${i + 1}: ${pat.name} -> ${line.trim()}`);
      }
    }
  }
}

// 2. Check for banned "Đèn Giao Thông" wording across product code, worker, samples & copy pack
const copyScanTargets = [
  ...walkFiles(path.join(repoRoot, "src"), [".ts", ".tsx", ".css"]),
  ...walkFiles(path.join(repoRoot, "worker"), [".py"]),
  ...walkFiles(path.join(repoRoot, "public/samples"), [".html"]),
  path.join(repoRoot, "docs/design/nobi-copy-pack.md"),
];

const BANNED_PHRASE = /đèn giao thông/iu;
const AFFIRMATIVE_ADVICE_PHRASE =
  /(?:thư\s+tư\s+vấn|nhận\s+định\s*(?:&|&amp;)\s*tư\s+vấn|tư\s+vấn\s+chuyên\s+sâu|tư\s+vấn\s+cá\s+nhân\s+hóa)/iu;
for (const file of copyScanTargets) {
  const rel = path.relative(repoRoot, file);
  // Allow the explicit negative-filter regex inside advisor-memo.ts / gate.ts
  const lines = readFileSync(file, "utf8").split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (BANNED_PHRASE.test(line)) {
      if (!/\/đèn giao thông\//iu.test(line) && !/never write 'đèn giao thông'/iu.test(line)) {
        failures.push(`${rel}:${i + 1}: banned phrase 'Đèn Giao Thông' -> ${line.trim()}`);
      }
    }
    if (AFFIRMATIVE_ADVICE_PHRASE.test(line)) {
      if (/\bnot in\b/i.test(line) && rel.includes("/tests/")) {
        continue;
      }
      failures.push(`${rel}:${i + 1}: affirmative 'tư vấn' wording -> ${line.trim()}`);
    }
  }
}

if (failures.length > 0) {
  console.error("FAIL: Tax-literal / banned-copy guard detected violations:");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

console.log(
  `OK: Zero hardcoded tax literals (${taxLiteralTargets.length} files) and zero banned copy phrases (${copyScanTargets.length} files).`,
);
