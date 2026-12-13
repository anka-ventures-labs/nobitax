import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

const copyPackPath = path.join(repoRoot, "docs/design/nobi-copy-pack.md");
const copyTsPath = path.join(repoRoot, "src/lib/copy/nobi-copy.ts");

const copyPackBytes = readFileSync(copyPackPath);
const actualHash = createHash("sha256").update(copyPackBytes).digest("hex");

const copyTsContent = readFileSync(copyTsPath, "utf8");
const hashMatch = copyTsContent.match(
  /export const NOBI_COPY_PACK_SHA256 =\s*"([a-f0-9]{64})" as const;/,
);
if (!hashMatch) {
  console.error(
    "FAIL: Could not locate NOBI_COPY_PACK_SHA256 in src/lib/copy/nobi-copy.ts",
  );
  process.exit(1);
}
const stampedHash = hashMatch[1];

if (actualHash !== stampedHash) {
  console.error(
    `FAIL: Copy pack SHA-256 drift detected!\n  Expected (stamped): ${stampedHash}\n  Actual (file):      ${actualHash}`,
  );
  process.exit(1);
}

// Verify all 14 R01..R14 labels exist verbatim in docs/design/nobi-copy-pack.md
const copyPackText = copyPackBytes.toString("utf8");
const labelMatches = [...copyTsContent.matchAll(/label: "(R\d{2} · [^"]+)"/g)];
if (labelMatches.length !== 14) {
  console.error(
    `FAIL: Expected 14 risk categories in nobi-copy.ts, found ${labelMatches.length}`,
  );
  process.exit(1);
}
for (const [, label] of labelMatches) {
  if (!copyPackText.includes(`\`${label}\``)) {
    console.error(
      `FAIL: Risk category label not verbatim in copy pack: ${label}`,
    );
    process.exit(1);
  }
}

// Verify notice version 2026-12-v4 matches copy pack
const versionMatch = copyTsContent.match(
  /export const CONSENT_NOTICE_VERSION = "([^"]+)" as const;/,
);
if (!versionMatch || !copyPackText.includes(`\`${versionMatch[1]}\``)) {
  console.error(
    `FAIL: CONSENT_NOTICE_VERSION (${versionMatch?.[1]}) missing from copy pack`,
  );
  process.exit(1);
}

console.log(
  `OK: Copy pack v0.6 SHA-256 verified (${actualHash}), notice=${versionMatch[1]}, 14/14 risk labels verbatim.`,
);
