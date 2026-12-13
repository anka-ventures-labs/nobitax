import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Pool, PoolClient, QueryResult } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as atumBotWebhookPost } from "@/app/api/atum/bot/webhook/route";
import { POST as checklistPost } from "@/app/api/checklist/route";
import { POST as checkoutPost } from "@/app/api/commerce/checkout/route";
import { POST as payosWebhookPost } from "@/app/api/commerce/payos-webhook/route";
import {
  authorizeAtumLink,
  matchAtumMember,
  redeemAtumLinkClaim,
} from "@/lib/atum/account-link";
import { devLoginWithEmail } from "@/lib/auth/session";
import {
  computePayosWebhookSignature,
  createCheckout,
  findPurchaseByOrderCodeAsync,
  getAccountPaidBalanceAsync,
  getPayosChecksumKey,
  grantMessagesOnceAsync,
  nextPayosOrderCodeAsync,
  PayosUnconfiguredError,
  recordWebhookReceiptHashAsync,
  reservePaidMessageTurnAsync,
  resetCommerceStore,
  resetMessageLedger,
  resolvePayosChecksumKey,
  saveEntitlementAsync,
  savePurchaseAsync,
  settlePaidMessageReservationAsync,
  verifyPayosWebhookSignature,
} from "@/lib/commerce";
import {
  recordBaselineConsent,
  recordScopedDocumentConsent,
  recordSingleBaselinePurposeChange,
} from "@/lib/consent/service";
import {
  MemoryNobitaxRepository,
  PgNobitaxRepository,
  resetRepository,
  setRepository,
} from "@/lib/db";
import {
  admitAndExecuteDeliverableRun,
  confirmAndDownloadDeliverableArtifact,
  findDeliverableRunByIdAsync,
  hasPkZipHeader,
  renderDeliverableWithWorker,
  resetDeliverablesStore,
  resolveWorkerUrl,
  saveDeliverableRunAsync,
  WorkerRenderError,
} from "@/lib/deliverables";
import { createSelfTaxEntity } from "@/lib/entities/vault";
import { resetNobiState } from "@/lib/nobi";
import {
  executeFullErasureSweep,
  openPrivacyRequest,
} from "@/lib/privacy/rights";
import {
  LocalFsStorageAdapter,
  resetStorageAdapter,
  setStorageAdapter,
} from "@/lib/storage";
import { handleAtumBotUpdate } from "@/lib/turn/atum-adapters";
import { executePrivateVerifiedTurn } from "@/lib/turn/executor";
import { scrubTurnPii } from "@/lib/turn/gate";
// @ts-expect-error ESM script without .d.ts
import { computeMigrationSha256, runMigrations } from "../scripts/migrate.mjs";

const REPO_ROOT = process.cwd();

describe("Codex Sol R2 — Pre-Deploy P0/P1/P2 Hardening Regressions", () => {
  let repo: MemoryNobitaxRepository;
  let tempDir: string;
  let storage: LocalFsStorageAdapter;
  const savedEnv: Record<string, string | undefined> = {};

  function setEnv(key: string, value: string | undefined) {
    if (!(key in savedEnv)) {
      savedEnv[key] = process.env[key];
    }
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  beforeEach(() => {
    repo = resetRepository();
    resetNobiState();
    resetCommerceStore();
    resetMessageLedger();
    resetDeliverablesStore();
    setEnv("NOBITAX_OFFLINE_MODE", "1");
    setEnv("OPENROUTER_API_KEY", undefined);
    setEnv("NOBITAX_WORKER_URL", undefined);
    setEnv("WORKER_URL", undefined);

    tempDir = mkdtempSync(path.join(os.tmpdir(), "nobitax-sol-r2-"));
    storage = new LocalFsStorageAdapter({
      rootDir: tempDir,
      hmacSecret: "sol-r2-storage-secret",
    });
    setStorageAdapter(storage);
  });

  afterEach(() => {
    for (const [key, val] of Object.entries(savedEnv)) {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    }
    for (const key of Object.keys(savedEnv)) {
      delete savedEnv[key];
    }
    resetStorageAdapter();
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function setupUser(email: string, entityName = "HKD Sol R2") {
    const login = await devLoginWithEmail({ email, displayName: entityName }, repo);
    await recordBaselineConsent(
      {
        accountId: login.account.id,
        locale: "vi",
        surface: "web",
        coreAccepted: true,
        adultAccepted: true,
        termsAccepted: true,
      },
      repo,
    );
    await recordScopedDocumentConsent(
      {
        accountId: login.account.id,
        locale: "vi",
        surface: "web",
        action: "grant",
      },
      repo,
    );
    const { entity } = await createSelfTaxEntity(
      {
        accountId: login.account.id,
        entityType: "hkd",
        customName: entityName,
        softwareStack: ["bank"],
        taxYear: 2026,
        activate: true,
      },
      repo,
    );
    return { account: login.account, rawToken: login.rawToken, entity };
  }

  async function completeEvidence(rawToken: string, entityId: string) {
    const csvText = [
      "Ngay giao dich,Noi dung chuyen khoan,Phat sinh Co",
      "2026-02-10,THANH TOAN DON HANG POS,250000000",
      "2026-05-12,THANH TOAN DON HANG POS,250000000",
      "2026-08-15,THANH TOAN DON HANG POS,250000000",
      "2026-11-18,THANH TOAN DON HANG POS,250000000",
    ].join("\n");
    const res = await checklistPost(
      new Request("http://localhost:3000/api/checklist", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${rawToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "parse_uploaded_doc",
          entityId,
          sourceKind: "bank_statement",
          csvText,
        }),
      }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.complete).toBe(true);
    return json;
  }

  // -------------------------------------------------------------------------
  // 1. PG-backed Commerce, Deliverables, Monotonic Order Code & Atomic Paid Debits
  // -------------------------------------------------------------------------
  it("Finding 1: backs commerce, webhook dedup, deliverables, monotonic order_code, and paid debits on PostgreSQL inside the same withAccountLock PoolClient tx", async () => {
    let seqOrder = 100_000;
    const txLog: Array<{ clientId: string; sql: string }> = [];
    const persistedPurchases = new Map<string, Record<string, unknown>>();
    const persistedWebhooks = new Set<string>();
    const persistedRuns = new Map<string, Record<string, unknown>>();
    let ledgerGrants = 0;
    let paidReservations = new Map<string, { status: string; bucket_kind: string }>();

    function makeClient(clientId: string): PoolClient {
      let txActive = false;
      let snapshotReservations: Map<string, { status: string; bucket_kind: string }> | null =
        null;

      return {
        async query(sql: string, params: unknown[] = []): Promise<QueryResult> {
          const s = sql.trim();
          txLog.push({ clientId, sql: s });

          if (s === "BEGIN") {
            txActive = true;
            snapshotReservations = new Map(
              [...paidReservations.entries()].map(([k, v]) => [k, { ...v }]),
            );
            return { rows: [], rowCount: 0 } as unknown as QueryResult;
          }
          if (s === "COMMIT") {
            txActive = false;
            snapshotReservations = null;
            return { rows: [], rowCount: 0 } as unknown as QueryResult;
          }
          if (s === "ROLLBACK") {
            if (txActive && snapshotReservations) {
              paidReservations = snapshotReservations;
            }
            txActive = false;
            return { rows: [], rowCount: 0 } as unknown as QueryResult;
          }
          if (s.startsWith("SELECT pg_advisory_xact_lock")) {
            return { rows: [{ pg_advisory_xact_lock: "" }], rowCount: 1 } as unknown as QueryResult;
          }
          if (s.includes("nextval('payos_order_code_seq')")) {
            seqOrder += 1;
            return { rows: [{ order_code: String(seqOrder) }], rowCount: 1 } as unknown as QueryResult;
          }
          if (s.startsWith("INSERT INTO purchases")) {
            const row = {
              id: params[0],
              idempotency_key: params[1],
              account_id: params[2],
              entity_id: params[3],
              tax_year: params[4],
              sku: params[5],
              amount_vnd: params[6],
              first_time_discount_applied: params[7],
              status: params[8],
              evidence_revision: params[9],
              evidence_snapshot_hash: params[10],
              payos_order_code: params[11],
              payos_qr_url: params[12],
              payos_transfer_note: params[13],
              receipt_hash: params[14],
              created_at: params[15],
              expires_at: params[16],
              paid_at: params[17],
            };
            persistedPurchases.set(String(params[11]), row);
            return { rows: [row], rowCount: 1 } as unknown as QueryResult;
          }
          if (s.startsWith("SELECT * FROM purchases WHERE payos_order_code")) {
            const row = persistedPurchases.get(String(params[0]));
            return { rows: row ? [row] : [], rowCount: row ? 1 : 0 } as unknown as QueryResult;
          }
          if (s.startsWith("INSERT INTO payos_webhook_events")) {
            const hash = String(params[0]);
            if (persistedWebhooks.has(hash)) {
              return { rows: [], rowCount: 0 } as unknown as QueryResult;
            }
            persistedWebhooks.add(hash);
            return { rows: [{ receipt_hash: hash }], rowCount: 1 } as unknown as QueryResult;
          }
          if (s.startsWith("INSERT INTO entitlements")) {
            return {
              rows: [
                {
                  id: params[0],
                  purchase_id: params[1],
                  account_id: params[2],
                  entity_id: params[3],
                  tax_year: params[4],
                  sku: params[5],
                  status: params[6],
                  hold_reason: params[7],
                  hold_message: params[8],
                  deliverable_run_id: params[9],
                  created_at: params[10],
                  updated_at: params[11],
                },
              ],
              rowCount: 1,
            } as unknown as QueryResult;
          }
          if (s.startsWith("INSERT INTO deliverable_runs")) {
            const row = {
              id: params[0],
              entitlement_id: params[1],
              account_id: params[2],
              entity_id: params[3],
              tax_year: params[4],
              sku: params[5],
              version_set_id: params[6],
              as_of_date: params[7],
              evidence_revision: params[8],
              evidence_snapshot_hash: params[9],
              consent_checkpoint_json: params[10] ? JSON.parse(String(params[10])) : null,
              status: params[11],
              current_stage: params[12],
              stage_labels_completed_json: JSON.parse(String(params[13])),
              hold_reason: params[14],
              watermark: params[15],
              artifacts_json: JSON.parse(String(params[16])),
              scorecard_json: params[17] ? JSON.parse(String(params[17])) : null,
              pre_export_receipts_json: JSON.parse(String(params[18])),
              created_at: params[19],
              updated_at: params[20],
            };
            persistedRuns.set(String(params[0]), row);
            return { rows: [row], rowCount: 1 } as unknown as QueryResult;
          }
          if (s.startsWith("SELECT * FROM deliverable_runs WHERE id")) {
            const row = persistedRuns.get(String(params[0]));
            return { rows: row ? [row] : [], rowCount: row ? 1 : 0 } as unknown as QueryResult;
          }
          if (s.includes("FROM message_ledger")) {
            return {
              rows:
                ledgerGrants > 0
                  ? [{ source_kind: "pack", delta: ledgerGrants, expires_at: null }]
                  : [],
              rowCount: ledgerGrants > 0 ? 1 : 0,
            } as unknown as QueryResult;
          }
          if (s.startsWith("INSERT INTO message_ledger")) {
            if (params[4] === "pack" || params[4] === "bonus" || params[4] === "pass") {
              ledgerGrants += Number(params[2]);
              return {
                rows: [
                  {
                    seq: 1,
                    id: params[0],
                    account_id: params[1],
                    delta: params[2],
                    balance_after: params[3],
                    source_kind: params[4],
                    source_ref: params[5],
                    expires_at: params[6],
                    created_at: params[7],
                  },
                ],
                rowCount: 1,
              } as unknown as QueryResult;
            }
            return { rows: [], rowCount: 1 } as unknown as QueryResult;
          }
          if (s.includes("GROUP BY bucket_kind")) {
            let cnt = 0;
            for (const r of paidReservations.values()) {
              if (r.status !== "released") cnt += 1;
            }
            return {
              rows: cnt > 0 ? [{ bucket_kind: "pack_or_bonus", cnt }] : [],
              rowCount: cnt > 0 ? 1 : 0,
            } as unknown as QueryResult;
          }
          if (s.startsWith("SELECT * FROM paid_message_reservations")) {
            const key = `${params[0]}:${params[1]}:${params[2]}`;
            const found = paidReservations.get(key);
            return {
              rows: found
                ? [
                    {
                      id: "pres_1",
                      account_id: params[0],
                      surface: params[1],
                      request_key: params[2],
                      bucket_kind: found.bucket_kind,
                      status: found.status,
                      created_at: new Date().toISOString(),
                      settled_at: null,
                    },
                  ]
                : [],
              rowCount: found ? 1 : 0,
            } as unknown as QueryResult;
          }
          if (s.startsWith("INSERT INTO paid_message_reservations")) {
            const key = `${params[1]}:${params[2]}:${params[3]}`;
            paidReservations.set(key, {
              status: "reserved",
              bucket_kind: String(params[4]),
            });
            return {
              rows: [
                {
                  id: params[0],
                  account_id: params[1],
                  surface: params[2],
                  request_key: params[3],
                  bucket_kind: params[4],
                  status: "reserved",
                  created_at: new Date().toISOString(),
                  settled_at: null,
                },
              ],
              rowCount: 1,
            } as unknown as QueryResult;
          }
          if (s.startsWith("UPDATE paid_message_reservations")) {
            const key = `${params[0]}:${params[1]}:${params[2]}`;
            const found = paidReservations.get(key);
            if (!found || found.status !== "reserved") {
              return { rows: [], rowCount: 0 } as unknown as QueryResult;
            }
            found.status = String(params[3]);
            return {
              rows: [
                {
                  id: "pres_1",
                  account_id: params[0],
                  surface: params[1],
                  request_key: params[2],
                  bucket_kind: found.bucket_kind,
                  status: found.status,
                  created_at: new Date().toISOString(),
                  settled_at: new Date().toISOString(),
                },
              ],
              rowCount: 1,
            } as unknown as QueryResult;
          }
          return { rows: [], rowCount: 0 } as unknown as QueryResult;
        },
        release() {
          // no-op
        },
      } as unknown as PoolClient;
    }

    let clientCount = 0;
    const poolClient = makeClient("pool");
    const mockPool = {
      query: (sql: string, params?: unknown[]) => poolClient.query(sql, params),
      async connect() {
        clientCount += 1;
        return makeClient(`tx_${clientCount}`);
      },
      async end() {
        // no-op
      },
    } as unknown as Pool;

    const pgRepo = new PgNobitaxRepository(mockPool);

    // Monotonic PG order code sequence
    const code1 = await nextPayosOrderCodeAsync(pgRepo);
    const code2 = await nextPayosOrderCodeAsync(pgRepo);
    expect(code1).toBe("100001");
    expect(code2).toBe("100002");

    // Persist purchase + webhook dedup + entitlement + deliverable run on PG
    const now = new Date().toISOString();
    await savePurchaseAsync(
      {
        id: "pur_pg_1",
        idempotencyKey: "idem_pg_1",
        accountId: "acc_pg",
        entityId: "ent_pg",
        taxYear: 2026,
        sku: "risk_audit",
        amountVnd: 190_000,
        firstTimeDiscountApplied: false,
        status: "pending",
        evidenceRevision: 1,
        evidenceSnapshotHash: "hash_1",
        payosOrderCode: code1,
        payosQrUrl: "https://qr",
        payosTransferNote: `NOBITAX ${code1}`,
        receiptHash: null,
        createdAt: now,
        expiresAt: now,
        paidAt: null,
      },
      pgRepo,
    );
    const loadedPurchase = await findPurchaseByOrderCodeAsync(code1, pgRepo);
    expect(loadedPurchase?.id).toBe("pur_pg_1");

    expect(await recordWebhookReceiptHashAsync("wh_hash_1", { purchaseId: "pur_pg_1" }, pgRepo)).toBe(true);
    expect(await recordWebhookReceiptHashAsync("wh_hash_1", { purchaseId: "pur_pg_1" }, pgRepo)).toBe(false);

    await saveEntitlementAsync(
      {
        id: "entl_pg_1",
        purchaseId: "pur_pg_1",
        accountId: "acc_pg",
        entityId: "ent_pg",
        taxYear: 2026,
        sku: "risk_audit",
        status: "admitted",
        holdReason: null,
        holdMessage: null,
        deliverableRunId: "run_pg_1",
        createdAt: now,
        updatedAt: now,
      },
      pgRepo,
    );

    await saveDeliverableRunAsync(
      {
        id: "run_pg_1",
        entitlementId: "entl_pg_1",
        accountId: "acc_pg",
        entityId: "ent_pg",
        taxYear: 2026,
        sku: "risk_audit",
        versionSetId: "vset_2026_12_seed_01",
        asOfDate: "2026-12-13",
        evidenceRevision: 1,
        evidenceSnapshotHash: "hash_1",
        consentCheckpointJson: null,
        status: "ready",
        currentStage: "publish",
        stageLabelsCompleted: ["prepare", "interpret", "render", "publish"],
        holdReason: null,
        watermark: "BẢN NHÁP",
        artifacts: [],
        scorecard: null,
        preExportReceipts: [],
        createdAt: now,
        updatedAt: now,
      },
      pgRepo,
    );
    expect((await findDeliverableRunByIdAsync("run_pg_1", pgRepo))?.status).toBe("ready");

    // Atomic rollback of paid debit inside PG withAccountLock transaction (P1.5)!
    await grantMessagesOnceAsync(
      { accountId: "acc_pg", amount: 5, sourceKind: "pack", sourceRef: "pur_pg_1" },
      pgRepo,
    );
    expect((await getAccountPaidBalanceAsync("acc_pg", Date.now(), pgRepo)).totalPaidRemaining).toBe(5);

    txLog.length = 0;
    await expect(
      pgRepo.withAccountLock("acc_pg", async () => {
        const res = await reservePaidMessageTurnAsync(
          { accountId: "acc_pg", surface: "web", requestKey: "req_rollback" },
          pgRepo,
        );
        expect(res.ok).toBe(true);
        await settlePaidMessageReservationAsync(
          "acc_pg",
          "web",
          "req_rollback",
          "committed",
          pgRepo,
        );
        throw new Error("simulated_turn_persist_failure");
      }),
    ).rejects.toThrow("simulated_turn_persist_failure");

    // Every statement in the lock (BEGIN, advisory lock, paid_message_reservations, message_ledger, ROLLBACK)
    // ran on the EXACT SAME tx PoolClient, and the rollback restored balance to 5!
    const txClientIds = new Set(txLog.map((e) => e.clientId));
    expect(txClientIds.size).toBe(1);
    expect([...txClientIds][0]).toMatch(/^tx_/);
    expect(txLog.some((e) => e.sql.startsWith("INSERT INTO paid_message_reservations"))).toBe(true);
    expect(txLog.some((e) => e.sql.startsWith("UPDATE paid_message_reservations"))).toBe(true);
    expect(txLog.some((e) => e.sql === "ROLLBACK")).toBe(true);
    expect((await getAccountPaidBalanceAsync("acc_pg", Date.now(), pgRepo)).totalPaidRemaining).toBe(5);
  });

  // -------------------------------------------------------------------------
  // 2. PayOS Fail-Closed Signing Key & Checkout Replay Isolation
  // -------------------------------------------------------------------------
  it("Finding 2: fails closed (503 payos_unconfigured / 401 invalid_signature) when PAYOS_CHECKSUM_KEY is unset outside tests and isolates checkout replay by (account_id, idempotency_key) + current eligibility/evidence", async () => {
    const userA = await setupUser("alice.pay@nobitax.test", "HKD Alice");
    const userB = await setupUser("bob.pay@nobitax.test", "HKD Bob");
    await completeEvidence(userA.rawToken, userA.entity.id);
    await completeEvidence(userB.rawToken, userB.entity.id);

    // 1. Fail-closed outside tests when PAYOS_CHECKSUM_KEY is unset
    setEnv("NODE_ENV", "production");
    setEnv("PAYOS_CHECKSUM_KEY", undefined);

    expect(resolvePayosChecksumKey()).toBeNull();
    expect(() => getPayosChecksumKey()).toThrow(PayosUnconfiguredError);
    const devSignedSig = computePayosWebhookSignature(
      { orderCode: "100001", amount: 190_000 },
      "dev-payos-checksum-key",
    );
    expect(
      verifyPayosWebhookSignature({ orderCode: "100001", amount: 190_000 }, devSignedSig),
    ).toBe(false);

    const unconfigRes = await payosWebhookPost(
      new Request("http://localhost:3000/api/commerce/payos-webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: "00",
          data: { orderCode: "100001", amount: 190_000 },
          signature: devSignedSig,
        }),
      }),
    );
    expect(unconfigRes.status).toBe(503);
    expect((await unconfigRes.json()).error).toBe("payos_unconfigured");

    // With PAYOS_CHECKSUM_KEY configured, wrong signature -> 401 invalid_signature
    setEnv("PAYOS_CHECKSUM_KEY", "real-prod-secret-key-xyz");
    const badSigRes = await payosWebhookPost(
      new Request("http://localhost:3000/api/commerce/payos-webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: "00",
          data: { orderCode: "100001", amount: 190_000 },
          signature: "f".repeat(64),
        }),
      }),
    );
    expect(badSigRes.status).toBe(401);
    expect((await badSigRes.json()).error).toBe("invalid_signature");

    // Restore NODE_ENV=test for session-authenticated checkout replay tests
    setEnv("NODE_ENV", "test");

    // 2. Checkout replay isolation across accounts with same idempotencyKey
    const chkA = await createCheckout(
      {
        accountId: userA.account.id,
        sku: "risk_audit",
        entityId: userA.entity.id,
        idempotencyKey: "shared-idem-key-1",
      },
      repo,
    );
    expect(chkA.ok).toBe(true);

    const chkB = await createCheckout(
      {
        accountId: userB.account.id,
        sku: "risk_audit",
        entityId: userB.entity.id,
        idempotencyKey: "shared-idem-key-1",
      },
      repo,
    );
    expect(chkB.ok).toBe(true);
    if (chkA.ok && chkB.ok) {
      expect(chkB.replayed).toBe(false);
      expect(chkB.purchase.id).not.toBe(chkA.purchase.id);
      expect(chkB.purchase.accountId).toBe(userB.account.id);
    }

    // Replaying same idempotencyKey with a DIFFERENT SKU -> 409 idempotency_key_conflict
    const skuConflict = await createCheckout(
      {
        accountId: userA.account.id,
        sku: "msg_pack_s",
        idempotencyKey: "shared-idem-key-1",
      },
      repo,
    );
    expect(skuConflict.ok).toBe(false);
    if (!skuConflict.ok) {
      expect(skuConflict.refusal.httpStatus).toBe(409);
      expect(skuConflict.refusal.code).toBe("idempotency_key_conflict");
    }

    // Replaying on commerceFree surface -> 403 commerce_free_surface
    const readerReplay = await createCheckout(
      {
        accountId: userA.account.id,
        sku: "risk_audit",
        entityId: userA.entity.id,
        commerceFree: true,
        idempotencyKey: "shared-idem-key-1",
      },
      repo,
    );
    expect(readerReplay.ok).toBe(false);
    if (!readerReplay.ok) {
      expect(readerReplay.refusal.httpStatus).toBe(403);
      expect(readerReplay.refusal.code).toBe("commerce_free_surface");
    }

    // Invalidate evidence for Alice -> replaying idempotencyKey MUST refuse with 422 evidence_incomplete!
    await checklistPost(
      new Request("http://localhost:3000/api/checklist", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${userA.rawToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "parse_uploaded_doc",
          entityId: userA.entity.id,
          sourceKind: "ocr_photo",
          blurryFieldCandidates: [
            { fieldId: "bf_replay", label: "Mờ", candidateValues: [1_000_000, 1_100_000] },
          ],
        }),
      }),
    );
    const staleReplayRes = await checkoutPost(
      new Request("http://localhost:3000/api/commerce/checkout", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${userA.rawToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          sku: "risk_audit",
          entityId: userA.entity.id,
          idempotencyKey: "shared-idem-key-1",
        }),
      }),
    );
    expect(staleReplayRes.status).toBe(422);
    expect((await staleReplayRes.json()).error).toBe("evidence_incomplete");
  });

  // -------------------------------------------------------------------------
  // 3. WORKER_URL alignment, Fail-Closed .xlsx Rendering & P2 404 Download
  // -------------------------------------------------------------------------
  it("Finding 3 + P2: aligns NOBITAX_WORKER_URL/WORKER_URL, fails closed on filing_pack .xlsx without worker (never CSV-as-.xlsx), and returns 404 artifact_not_found on unmatched filename/kind", async () => {
    // Env alignment: NOBITAX_WORKER_URL ?? WORKER_URL
    setEnv("NOBITAX_WORKER_URL", undefined);
    setEnv("WORKER_URL", "http://127.0.0.1:3101");
    expect(resolveWorkerUrl()).toBe("http://127.0.0.1:3101");
    setEnv("NOBITAX_WORKER_URL", "http://127.0.0.1:3199");
    expect(resolveWorkerUrl()).toBe("http://127.0.0.1:3199");

    // bootstrap-pg17.sh writes BOTH WORKER_URL + NOBITAX_WORKER_URL + generates NOBITAX_WORKER_HMAC_SECRET
    const bootstrapSrc = readFileSync(
      path.join(REPO_ROOT, "infra/asus/bootstrap-pg17.sh"),
      "utf8",
    );
    expect(bootstrapSrc).toContain("NOBITAX_WORKER_URL=http://127.0.0.1:%s");
    expect(bootstrapSrc).toContain("WORKER_URL=http://127.0.0.1:%s");
    expect(bootstrapSrc).toContain("NOBITAX_WORKER_HMAC_SECRET=");

    // Fail-closed filing_pack .xlsx rendering when worker is unconfigured
    setEnv("NOBITAX_WORKER_URL", undefined);
    setEnv("WORKER_URL", undefined);
    await expect(
      renderDeliverableWithWorker({
        kind: "filing_pack",
        snapshot: { entity_name: "HKD Fail Closed", tax_year: 2026 },
      }),
    ).rejects.toBeInstanceOf(WorkerRenderError);

    // Fail-closed when worker returns non-ZIP CSV bytes inside an .xlsx artifact!
    const fakeCsvWorkerFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          status: "ok",
          kind: "filing_pack",
          watermark: "BẢN NHÁP",
          pdf_available: false,
          pdf_backend: null,
          artifacts: [
            {
              kind: "hkd_workbook_xlsx",
              filename: "So_doanh_thu.xlsx",
              content_type:
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              sha256: "a".repeat(64),
              size_bytes: 20,
              encoding: "base64",
              content: Buffer.from("col1,col2\n1,2\n", "utf8").toString("base64"),
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    await expect(
      renderDeliverableWithWorker(
        { kind: "filing_pack", snapshot: { entity_name: "HKD Fake CSV", tax_year: 2026 } },
        {
          workerUrl: "http://127.0.0.1:3101",
          hmacSecret: "test-secret",
          fetchImpl: fakeCsvWorkerFetch,
        },
      ),
    ).rejects.toThrow(/PKZIP/i);

    // Workflow marks filing_pack stage uncertain / run failed when worker is unavailable (zero artifacts published!)
    const user = await setupUser("xlsx.fail@nobitax.test", "HKD XLSX");
    await completeEvidence(user.rawToken, user.entity.id);
    const profRes = await checklistPost(
      new Request("http://localhost:3000/api/checklist", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `nobitax_session=${user.rawToken}`,
        },
        body: JSON.stringify({
          action: "set_filing_profile",
          entityId: user.entity.id,
          taxpayerName: "Nguyễn Văn A",
          taxCode: "079092001234",
          businessAddress: "12 Nguyễn Huệ, TP.HCM",
          taxAuthority: "Thuế cơ sở Quận 1 — Thuế TP.HCM",
          hkdCategory: "distribution",
          resident: true,
        }),
      }),
    );
    expect(profRes.status).toBe(200);

    const { run: failedRun, workflowResult } = await admitAndExecuteDeliverableRun(
      {
        id: "entl_xlsx_fail",
        purchaseId: "pur_xlsx_fail",
        accountId: user.account.id,
        entityId: user.entity.id,
        taxYear: 2026,
        sku: "filing_pack",
        status: "admitted",
        holdReason: null,
        holdMessage: null,
        deliverableRunId: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      { repo, storage },
    );
    expect(workflowResult.status).toBe("uncertain");
    expect(failedRun.status).toBe("failed");
    expect(failedRun.artifacts).toHaveLength(0);

    // Explicit test-fixture mode emits real PK\x03\x04 ZIP header (NEVER CSV!)
    const fixtureRes = await renderDeliverableWithWorker(
      { kind: "filing_pack", snapshot: { entity_name: "HKD Fixture", tax_year: 2026 } },
      { allowTestFixtureXlsx: true },
    );
    const xlsxArt = fixtureRes.artifacts.find((a) => a.filename.endsWith(".xlsx"))!;
    expect(hasPkZipHeader(Buffer.from(xlsxArt.content, "base64"))).toBe(true);

    // P2: Download with unmatched explicit filename or kind returns 404 artifact_not_found (never falls back to artifacts[0])
    const { run: readyRun } = await admitAndExecuteDeliverableRun(
      {
        id: "entl_dl_p2",
        purchaseId: "pur_dl_p2",
        accountId: user.account.id,
        entityId: user.entity.id,
        taxYear: 2026,
        sku: "risk_audit",
        status: "admitted",
        holdReason: null,
        holdMessage: null,
        deliverableRunId: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      { repo, storage },
    );
    expect(readyRun.status).toBe("ready");

    const badFilename = await confirmAndDownloadDeliverableArtifact(
      {
        accountId: user.account.id,
        runId: readyRun.id,
        filename: "does_not_exist.xlsx",
        confirmedDraftDisclaimer: true,
      },
      storage,
      repo,
    );
    expect(badFilename.ok).toBe(false);
    if (!badFilename.ok) {
      expect(badFilename.httpStatus).toBe(404);
      expect(badFilename.code).toBe("artifact_not_found");
    }

    const badKind = await confirmAndDownloadDeliverableArtifact(
      {
        accountId: user.account.id,
        runId: readyRun.id,
        kind: "nonexistent_kind",
        confirmedDraftDisclaimer: true,
      },
      storage,
      repo,
    );
    expect(badKind.ok).toBe(false);
    if (!badKind.ok) {
      expect(badKind.httpStatus).toBe(404);
      expect(badKind.code).toBe("artifact_not_found");
    }
  });

  // -------------------------------------------------------------------------
  // 4. P0.1: Never revive blocked reply after withdrawing + regranting adult consent
  // -------------------------------------------------------------------------
  it("P0.1: verifies BOTH core AND adult epochs on turn replay so withdrawing+regranting adult NEVER revives a blocked reply, and 006 drops legacy global UNIQUE(request_key)", async () => {
    const migSql = readFileSync(
      path.join(REPO_ROOT, "database/migrations/006_sol_r2_hardening.sql"),
      "utf8",
    );
    expect(migSql).toContain("DROP CONSTRAINT IF EXISTS");
    expect(migSql).toContain("idx_turns_account_surface_request_key");
    expect(migSql).toContain("idx_starter_reservations_account_surface_request_key");
    expect(migSql).toContain("paid_message_reservations");
    expect(migSql).toContain("adult_consent_epoch");

    const user = await setupUser("adult.replay@nobitax.test", "HKD Adult Replay");

    // Mid-turn adult withdrawal (core stays unchanged at epoch 1!)
    const first = await executePrivateVerifiedTurn(
      {
        accountId: user.account.id,
        requestKey: "req_adult_block_revive",
        userText: "Hướng dẫn lập sổ doanh thu hộ kinh doanh",
        surface: "web",
        hooks: {
          onBeforeDelivery: async () => {
            await recordSingleBaselinePurposeChange(
              {
                accountId: user.account.id,
                purpose: "adult",
                action: "withdraw",
                locale: "vi",
                surface: "web",
              },
              repo,
            );
          },
        },
      },
      repo,
    );
    expect(first.kind).toBe("completed");
    if (first.kind === "completed") {
      expect(first.deliveredToSurface).toBe(false);
      expect(first.deliveryBlockedReason).toBe("stale_consent_epoch");
    }

    // Regrant ONLY adult (core epoch is STILL 1, adult epoch is now 3!)
    await recordSingleBaselinePurposeChange(
      {
        accountId: user.account.id,
        purpose: "adult",
        action: "grant",
        locale: "vi",
        surface: "web",
      },
      repo,
    );

    // Replay same requestKey MUST be refused with consent_required — NEVER revive blocked reply!
    const replay = await executePrivateVerifiedTurn(
      {
        accountId: user.account.id,
        requestKey: "req_adult_block_revive",
        userText: "Hướng dẫn lập sổ doanh thu hộ kinh doanh",
        surface: "web",
      },
      repo,
    );
    expect(replay.kind).toBe("refused");
    if (replay.kind === "refused") {
      expect(replay.code).toBe("consent_required");
    }
  });

  // -------------------------------------------------------------------------
  // 5. P0.2: Claim atum_link_events(event_id) FIRST before mutating bindings
  // -------------------------------------------------------------------------
  it("P0.2: claims atum_link_events(event_id) with INSERT ... ON CONFLICT DO NOTHING RETURNING FIRST before mutating bindings; 0 rows stops immediately", async () => {
    const executedSql: string[] = [];
    const seenEvents = new Map<string, Record<string, unknown>>();
    const claimRow = {
      id: "alc_p02",
      claim_token: "clm_p02",
      atum_member_id: "mem_p02",
      account_id: "acc_p02",
      local_account_confirmed: true,
      lifecycle_acknowledged: false,
      status: "authorized",
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      redeemed_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const mockClient = {
      async query(sql: string, params: unknown[] = []): Promise<QueryResult> {
        const s = sql.trim();
        executedSql.push(s);
        if (s.startsWith("SELECT * FROM atum_link_claims")) {
          return { rows: [claimRow], rowCount: 1 } as unknown as QueryResult;
        }
        if (s.includes("MAX(link_epoch)")) {
          return { rows: [{ link_epoch: 0, binding_revision: 0 }], rowCount: 1 } as unknown as QueryResult;
        }
        if (s.startsWith("INSERT INTO atum_link_events")) {
          const eventId = String(params[0]);
          if (seenEvents.has(eventId)) {
            return { rows: [], rowCount: 0 } as unknown as QueryResult;
          }
          const rec = {
            seq: 1,
            event_id: eventId,
            atum_member_id: params[1],
            account_id: params[2],
            event_type: params[3],
            link_epoch: params[4],
            binding_revision: params[5],
            payload_json: JSON.parse(String(params[6])),
            created_at: params[7],
          };
          seenEvents.set(eventId, rec);
          return { rows: [rec], rowCount: 1 } as unknown as QueryResult;
        }
        if (s.startsWith("SELECT * FROM atum_link_events WHERE event_id")) {
          const rec = seenEvents.get(String(params[0]));
          return { rows: rec ? [rec] : [], rowCount: rec ? 1 : 0 } as unknown as QueryResult;
        }
        if (s.startsWith("INSERT INTO atum_account_links")) {
          return {
            rows: [
              {
                id: params[0],
                account_id: params[1],
                atum_member_id: params[2],
                status: params[3],
                link_epoch: params[4],
                binding_revision: params[5],
                acknowledged_at: params[6],
                withdrawn_at: params[7],
                created_at: params[8],
                updated_at: params[9],
              },
            ],
            rowCount: 1,
          } as unknown as QueryResult;
        }
        return { rows: [], rowCount: 0 } as unknown as QueryResult;
      },
      release() {
        // no-op
      },
    } as unknown as PoolClient;

    const pgRepo = new PgNobitaxRepository({
      query: (sql: string, params?: unknown[]) => mockClient.query(sql, params),
      async connect() {
        return mockClient;
      },
      async end() {
        // no-op
      },
    } as unknown as Pool);

    // Pre-insert event_id for a DIFFERENT account/claim -> duplicate collision!
    seenEvents.set("evt_dup_race", {
      seq: 1,
      event_id: "evt_dup_race",
      atum_member_id: "mem_other",
      account_id: "acc_other",
      event_type: "claim_redeemed",
      link_epoch: 1,
      binding_revision: 1,
      payload_json: { claimId: "alc_other" },
      created_at: new Date().toISOString(),
    });

    const dupRes = await redeemAtumLinkClaim(
      {
        claimToken: "clm_p02",
        eventId: "evt_dup_race",
        lifecycleAcknowledged: true,
        botPersonId: 999111,
        specialistSubject: "spec_p02",
      },
      pgRepo,
    );
    expect(dupRes.ok).toBe(false);
    if (!dupRes.ok) {
      expect(dupRes.code).toBe("duplicate_event_id");
    }
    // ZERO binding mutations were executed!
    expect(
      executedSql.some(
        (s) =>
          s.includes("INSERT INTO atum_account_links") ||
          s.includes("INSERT INTO atum_bot_bindings") ||
          s.includes("INSERT INTO atum_specialist_subjects") ||
          s.includes("UPDATE atum_link_claims"),
      ),
    ).toBe(false);

    // Fresh event_id: INSERT INTO atum_link_events runs STRICTLY BEFORE INSERT INTO atum_account_links!
    executedSql.length = 0;
    const okRes = await redeemAtumLinkClaim(
      {
        claimToken: "clm_p02",
        eventId: "evt_fresh_p02",
        lifecycleAcknowledged: true,
        botPersonId: 999111,
        specialistSubject: "spec_p02",
      },
      pgRepo,
    );
    expect(okRes.ok).toBe(true);
    const eventIdx = executedSql.findIndex((s) =>
      s.startsWith("INSERT INTO atum_link_events"),
    );
    const linkIdx = executedSql.findIndex((s) =>
      s.startsWith("INSERT INTO atum_account_links"),
    );
    expect(eventIdx).toBeGreaterThan(-1);
    expect(linkIdx).toBeGreaterThan(eventIdx);
    expect(executedSql[eventIdx]).toContain("ON CONFLICT (event_id) DO NOTHING");
    expect(executedSql[eventIdx]).toContain("RETURNING *");
  });

  // -------------------------------------------------------------------------
  // 6. P1.4: migrate.mjs legacy filename->version upgrade + checksum verification + deploy-dev.sh PID check
  // -------------------------------------------------------------------------
  it("P1.4: scripts/migrate.mjs upgrades legacy schema_migrations(filename) transactionally, enforces checksum mismatches, and deploy-dev.sh matches exact APP_DIR only", async () => {
    const migDir = mkdtempSync(path.join(os.tmpdir(), "nobitax-mig-test-"));
    try {
      const sql1 = "CREATE TABLE t1 (id INT);";
      const sql2 = "CREATE TABLE t2 (id INT);";
      writeFileSync(path.join(migDir, "001_first.sql"), sql1, "utf8");
      writeFileSync(path.join(migDir, "002_second.sql"), sql2, "utf8");

      const cols = new Set(["filename", "applied_at"]);
      const rows = new Map<string, string>([["001_first.sql", ""]]);
      const sqlLog: string[] = [];

      const mockMigClient = {
        async query(sql: string, params: unknown[] = []) {
          const s = sql.trim();
          sqlLog.push(s);
          if (s.includes("information_schema.columns")) {
            return { rows: [...cols].map((c) => ({ column_name: c })) };
          }
          if (s.includes("RENAME COLUMN filename TO version")) {
            cols.delete("filename");
            cols.add("version");
            return { rows: [] };
          }
          if (s.includes("ADD COLUMN IF NOT EXISTS sha256")) {
            cols.add("sha256");
            return { rows: [] };
          }
          if (s.startsWith("SELECT version, sha256 FROM schema_migrations")) {
            return {
              rows: [...rows.entries()].map(([version, sha256]) => ({ version, sha256 })),
            };
          }
          if (s.startsWith("UPDATE schema_migrations SET sha256")) {
            rows.set(String(params[0]), String(params[1]));
            return { rows: [] };
          }
          if (s.startsWith("INSERT INTO schema_migrations")) {
            rows.set(String(params[0]), String(params[1]));
            return { rows: [] };
          }
          return { rows: [] };
        },
      };

      const res1 = await runMigrations({
        dir: migDir,
        client: mockMigClient,
        logger: { log: () => undefined },
      });
      expect(cols.has("version")).toBe(true);
      expect(cols.has("filename")).toBe(false);
      expect(cols.has("sha256")).toBe(true);
      expect(res1.newlyApplied).toBe(1);
      expect(res1.backfilled).toBe(1);
      expect(rows.get("001_first.sql")).toBe(computeMigrationSha256(sql1));
      expect(rows.get("002_second.sql")).toBe(computeMigrationSha256(sql2));

      // Mutate an already-applied migration -> MUST throw checksum mismatch!
      writeFileSync(path.join(migDir, "001_first.sql"), "CREATE TABLE t1_tampered (id INT);", "utf8");
      await expect(
        runMigrations({
          dir: migDir,
          client: mockMigClient,
          logger: { log: () => undefined },
        }),
      ).rejects.toThrow(/checksum mismatch/i);
    } finally {
      rmSync(migDir, { recursive: true, force: true });
    }

    // Verify deploy-dev.sh pid_belongs_to_nobitax uses /proc/<pid>/cwd + start_time + port ownership (Next.js 15 overwrites argv[0] to "next-server")
    const deploySrc = readFileSync(
      path.join(REPO_ROOT, "infra/asus/deploy-dev.sh"),
      "utf8",
    );
    expect(deploySrc).toContain('readlink -f "/proc/${pid}/cwd"');
    expect(deploySrc).toContain("proc_start_time");
    expect(deploySrc).toContain("verify_pid_owns_port");
    expect(deploySrc).toContain('"$cmdline" == *"next-server"*');
    // Execute a small bash check exercising the exact matching logic
    const checkOut = execFileSync(
      "bash",
      [
        "-c",
        `
        APP_DIR="/home/minhnkn/services/nobitax/app"
        match_pid() {
          local cmdline="$1"
          local kind="$2"
          [[ "$cmdline" == *"\${APP_DIR}"* ]] || return 1
          case "$kind" in
            nobitax-web) [[ "$cmdline" == *"next"* ]] ;;
            nobitax-worker) [[ "$cmdline" == *"uvicorn"* || "$cmdline" == *"main.py"* ]] ;;
          esac
        }
        match_pid "node /home/minhnkn/services/moonvn/node_modules/.bin/next start" nobitax-web && echo BAD_WEB || echo OK_WEB_REJECT
        match_pid "/home/minhnkn/services/other/.venv/bin/uvicorn main:app" nobitax-worker && echo BAD_WRK || echo OK_WRK_REJECT
        match_pid "node /home/minhnkn/services/nobitax/app/node_modules/.bin/next start -p 3100" nobitax-web && echo OK_WEB_ACCEPT || echo BAD_ACCEPT
        match_pid "/home/minhnkn/services/nobitax/app/worker/.venv/bin/uvicorn main:app --app-dir /home/minhnkn/services/nobitax/app/worker" nobitax-worker && echo OK_WRK_ACCEPT || echo BAD_WRK_ACCEPT
        `,
      ],
      { encoding: "utf8" },
    );
    expect(checkOut).toContain("OK_WEB_REJECT");
    expect(checkOut).toContain("OK_WRK_REJECT");
    expect(checkOut).toContain("OK_WEB_ACCEPT");
    expect(checkOut).toContain("OK_WRK_ACCEPT");
    expect(checkOut).not.toContain("BAD_");
  });

  // -------------------------------------------------------------------------
  // 7. P1.5: Starter & Paid Reservations Scoped to (account_id, surface, request_key)
  // -------------------------------------------------------------------------
  it("P1.5: scopes both starter and paid reservations to (account_id, surface, request_key) so separate surfaces never share one debit", async () => {
    const user = await setupUser("surface.scope@nobitax.test", "HKD Surface");
    const match = await matchAtumMember({ atumMemberId: "mem_surf_1" }, repo);
    await authorizeAtumLink(
      {
        claimToken: match.claimToken,
        accountId: user.account.id,
        confirmLocalAccount: true,
      },
      repo,
    );
    await redeemAtumLinkClaim(
      {
        claimToken: match.claimToken,
        eventId: "evt_surf_1",
        lifecycleAcknowledged: true,
        botPersonId: 505050,
      },
      repo,
    );

    // Same requestKey on `web` and `atum_bot` -> MUST consume 2 separate starter messages!
    const webStarter = await executePrivateVerifiedTurn(
      {
        accountId: user.account.id,
        requestKey: "shared_req_starter",
        userText: "Hỏi thuế hộ kinh doanh web",
        surface: "web",
      },
      repo,
    );
    expect(webStarter.kind).toBe("completed");
    if (webStarter.kind === "completed") expect(webStarter.starterRemaining).toBe(4);

    const botStarter = await executePrivateVerifiedTurn(
      {
        accountId: user.account.id,
        requestKey: "shared_req_starter",
        userText: "Hỏi thuế hộ kinh doanh bot",
        surface: "atum_bot",
        atumLinkEpoch: 1,
        atumBindingRevision: 1,
        targetChatId: 505050,
      },
      repo,
    );
    expect(botStarter.kind).toBe("completed");
    if (botStarter.kind === "completed") expect(botStarter.starterRemaining).toBe(3);

    // Exhaust remaining 3 starter messages
    for (let i = 1; i <= 3; i += 1) {
      await executePrivateVerifiedTurn(
        {
          accountId: user.account.id,
          requestKey: `burn_starter_${i}`,
          userText: `Câu hỏi ${i}`,
          surface: "web",
        },
        repo,
      );
    }

    // Grant 10 paid messages -> same requestKey on `web` and `atum_bot` MUST debit 2 paid messages!
    await grantMessagesOnceAsync(
      { accountId: user.account.id, amount: 10, sourceKind: "pack", sourceRef: "pur_surf_1" },
      repo,
    );

    const webPaid = await executePrivateVerifiedTurn(
      {
        accountId: user.account.id,
        requestKey: "shared_req_paid",
        userText: "Câu hỏi trả phí trên web",
        surface: "web",
      },
      repo,
    );
    expect(webPaid.kind).toBe("completed");
    if (webPaid.kind === "completed") expect(webPaid.paidRemaining).toBe(9);

    const botPaid = await executePrivateVerifiedTurn(
      {
        accountId: user.account.id,
        requestKey: "shared_req_paid",
        userText: "Câu hỏi trả phí trên bot",
        surface: "atum_bot",
        atumLinkEpoch: 1,
        atumBindingRevision: 1,
        targetChatId: 505050,
      },
      repo,
    );
    expect(botPaid.kind).toBe("completed");
    if (botPaid.kind === "completed") expect(botPaid.paidRemaining).toBe(8);
  });

  // -------------------------------------------------------------------------
  // 8. P1.6: Atomic outbox `sending` claim under lock + webhook returns 503 on failure
  // -------------------------------------------------------------------------
  it("P1.6: marks outbox sending under lock before sendMessage, reverts to pending on failure, and webhook returns HTTP 503 for Atum retry", async () => {
    const user = await setupUser("bot.retry@nobitax.test", "HKD Bot Retry");
    const match = await matchAtumMember({ atumMemberId: "mem_bot_r2" }, repo);
    await authorizeAtumLink(
      {
        claimToken: match.claimToken,
        accountId: user.account.id,
        confirmLocalAccount: true,
      },
      repo,
    );
    await redeemAtumLinkClaim(
      {
        claimToken: match.claimToken,
        eventId: "evt_bot_r2",
        lifecycleAcknowledged: true,
        botPersonId: 606060,
      },
      repo,
    );

    // Observe outbox status DURING sendMessage -> MUST be 'sending'!
    let statusDuringSend: string | undefined;
    const failingFetch: typeof fetch = async (url) => {
      if (String(url).includes("sendMessage")) {
        const rows = await repo.listOutboxDeliveries(user.account.id);
        statusDuringSend = rows[0]?.status;
        return new Response("upstream_error", { status: 502 });
      }
      return new Response(JSON.stringify({ ok: true, result: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const failRes = await handleAtumBotUpdate(
      {
        update_id: 9101,
        message: {
          message_id: 401,
          from: { id: 606060, language_code: "vi" },
          chat: { id: 606060, type: "private" },
          text: "Hỏi hạn nộp tờ khai HKD",
        },
      },
      {
        repo,
        botToken: "bot-tok-r2",
        fetchImpl: failingFetch,
      },
    );
    expect(statusDuringSend).toBe("sending");
    expect(failRes.ok).toBe(false);
    expect(failRes.action).toBe("delivery_failed");
    const afterFailOutbox = await repo.listOutboxDeliveries(user.account.id);
    expect(afterFailOutbox[0]?.status).toBe("pending");
    expect(afterFailOutbox[0]?.attempts).toBe(1);

    // Webhook HTTP route returns 503 on delivery_failed (NOT 200!)
    setEnv("ATUM_BOT_WEBHOOK_SECRET", "wh-secret-r2");
    setEnv("ATUM_BOT_TOKEN", "bot-tok-r2");
    setEnv("NOBITAX_BOT_SKIP_REMOTE_SEND", "0");
    setRepository(repo);

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL | Request) => {
      if (String(url).includes("sendMessage")) {
        return new Response("bad_gateway", { status: 502 });
      }
      return new Response(JSON.stringify({ ok: true, result: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    try {
      const httpRes = await atumBotWebhookPost(
        new Request("http://localhost:3000/api/atum/bot/webhook", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-atum-bot-api-secret-token": "wh-secret-r2",
          },
          body: JSON.stringify({
            update_id: 9102,
            message: {
              message_id: 402,
              from: { id: 606060, language_code: "vi" },
              chat: { id: 606060, type: "private" },
              text: "Hỏi thuế hộ kinh doanh lần 2",
            },
          }),
        }),
      );
      expect(httpRes.status).toBe(503);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  // -------------------------------------------------------------------------
  // 9. P1.7: Fence publish storage writes under withAccountLock against erasure & consent
  // -------------------------------------------------------------------------
  it("P1.7: fences publish under withAccountLock so erasure or sensitive_doc_processing withdrawal right before publish writes ZERO artifacts to storage", async () => {
    // Case A: Erasure sweep right before publish -> zero artifacts written!
    const userErase = await setupUser("erase.race@nobitax.test", "HKD Erase Race");
    await completeEvidence(userErase.rawToken, userErase.entity.id);

    const { run: erasedRun, workflowResult: eraseWf } = await admitAndExecuteDeliverableRun(
      {
        id: "entl_erase_race",
        purchaseId: "pur_erase_race",
        accountId: userErase.account.id,
        entityId: userErase.entity.id,
        taxYear: 2026,
        sku: "risk_audit",
        status: "admitted",
        holdReason: null,
        holdMessage: null,
        deliverableRunId: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        repo,
        storage,
        onBeforeStage: async (stage) => {
          if (stage === "publish") {
            const req = await openPrivacyRequest(
              { accountId: userErase.account.id, requestType: "erasure" },
              repo,
            );
            await executeFullErasureSweep(userErase.account.id, req.id, repo, storage);
          }
        },
      },
    );
    expect(eraseWf.status).not.toBe("cached");
    expect(erasedRun.status).toBe("cancelled");
    expect(erasedRun.holdReason).toBe("account_erased_before_publish");
    expect(await storage.countPrefix(`artifacts/${userErase.account.id}`)).toBe(0);

    // Case B: Document consent withdrawn right before publish -> zero artifacts written!
    const userConsent = await setupUser("doc.withdraw@nobitax.test", "HKD Doc Withdraw");
    await completeEvidence(userConsent.rawToken, userConsent.entity.id);

    const { run: consentRun, workflowResult: consentWf } = await admitAndExecuteDeliverableRun(
      {
        id: "entl_doc_withdraw",
        purchaseId: "pur_doc_withdraw",
        accountId: userConsent.account.id,
        entityId: userConsent.entity.id,
        taxYear: 2026,
        sku: "risk_audit",
        status: "admitted",
        holdReason: null,
        holdMessage: null,
        deliverableRunId: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        repo,
        storage,
        onBeforeStage: async (stage) => {
          if (stage === "publish") {
            await recordScopedDocumentConsent(
              {
                accountId: userConsent.account.id,
                locale: "vi",
                surface: "web",
                action: "withdraw",
              },
              repo,
            );
          }
        },
      },
    );
    expect(consentWf.status).not.toBe("cached");
    expect(consentRun.status).toBe("cancelled");
    expect(consentRun.holdReason).toBe("consent_withdrawn_before_publish");
    expect(await storage.countPrefix(`artifacts/${userConsent.account.id}`)).toBe(0);
  });

  // -------------------------------------------------------------------------
  // 10. P1.8: LC2 checkConsentStillCurrent() before EVERY outbound model dispatch round
  // -------------------------------------------------------------------------
  it("P1.8: invokes checkConsentStillCurrent before EVERY LC2 OpenRouter dispatch round and aborts Round 2 immediately after mid-turn consent withdrawal", async () => {
    const user = await setupUser("lc2.consent@nobitax.test", "HKD LC2 Consent");
    setEnv("OPENROUTER_API_KEY", "sk-test-lc2");
    setEnv("NOBITAX_OFFLINE_MODE", "0");

    let outboundDispatchCount = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      outboundDispatchCount += 1;
      // Round 1 returns a tool call AND withdraws adult consent before Round 2 can dispatch!
      if (outboundDispatchCount === 1) {
        await recordSingleBaselinePurposeChange(
          {
            accountId: user.account.id,
            purpose: "adult",
            action: "withdraw",
            locale: "vi",
            surface: "web",
          },
          repo,
        );
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    {
                      id: "call_1",
                      type: "function",
                      function: {
                        name: "load_skill",
                        arguments: JSON.stringify({ name: "nobi-boundaries" }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      // Should NEVER reach Round 2!
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "Should never dispatch" } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    try {
      const res = await executePrivateVerifiedTurn(
        {
          accountId: user.account.id,
          requestKey: "req_lc2_consent_abort",
          userText: "Kiểm tra nghĩa vụ thuế hộ kinh doanh",
          surface: "web",
        },
        repo,
      );
      expect(outboundDispatchCount).toBe(1);
      expect(res.kind).toBe("completed");
      if (res.kind === "completed") {
        expect(res.deliveredToSurface).toBe(false);
        expect(res.deliveryBlockedReason).toBe("stale_consent_epoch");
        expect(res.debited).toBe(false);
      }
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  // -------------------------------------------------------------------------
  // 11. P1.9: scrubTurnPii redacts 9-digit CMND even alongside other PII + post-lock abort check
  // -------------------------------------------------------------------------
  it("P1.9: scrubs 9-digit CMND even when email/phone were already redacted earlier, and aborts cleanly when signal fires while waiting for commit withAccountLock", async () => {
    const scrubbed = scrubTurnPii(
      "Liên hệ email nam@example.vn, SĐT 0912345678, số 241234567, doanh thu 1,85 tỷ và lương 40 triệu",
    );
    expect(scrubbed.redacted).toBe(true);
    expect(scrubbed.sanitizedText).toContain("[EMAIL_MASKED]");
    expect(scrubbed.sanitizedText).toContain("[PHONE_MASKED]");
    expect(scrubbed.sanitizedText).toContain("[CMND_MASKED]");
    expect(scrubbed.sanitizedText).not.toContain("241234567");
    expect(scrubbed.sanitizedText).toContain("1,85 tỷ");
    expect(scrubbed.sanitizedText).toContain("40 triệu");

    // Post-lock AbortSignal race: abort fires AFTER pre-lock check while waiting to enter commit withAccountLock!
    const user = await setupUser("abort.lock@nobitax.test", "HKD Abort Lock");
    const controller = new AbortController();

    let lockCalls = 0;
    const origWithLock = repo.withAccountLock.bind(repo);
    repo.withAccountLock = async <T,>(accountId: string, fn: () => Promise<T>): Promise<T> => {
      lockCalls += 1;
      // 1st lock = admission, 2nd lock = consent checkpoint inside writer, last lock = commit!
      // Abort right when commit lock is being acquired (after line 853 check already passed!).
      return origWithLock(accountId, async () => {
        if (lockCalls >= 4 && !controller.signal.aborted) {
          controller.abort(new Error("aborted_while_waiting_for_commit_lock"));
        }
        return fn();
      });
    };

    const abortedRes = await executePrivateVerifiedTurn(
      {
        accountId: user.account.id,
        requestKey: "req_post_lock_abort",
        userText: "Hỏi thuế hộ kinh doanh",
        surface: "web",
        signal: controller.signal,
      },
      repo,
    );
    expect(abortedRes.kind).toBe("refused");
    if (abortedRes.kind === "refused") {
      expect(abortedRes.code).toBe("aborted");
    }
    // Zero messages persisted, zero starter slots debited!
    expect(await repo.listAllAccountTurnMessages(user.account.id)).toHaveLength(0);
    expect(await repo.countActiveStarterReservations(user.account.id)).toBe(0);
  });
});
