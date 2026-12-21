import {
  computePnlReport,
  createSharedSnapshotCache,
  isoToLocalDay,
  periodToDays,
  type AttentionItem,
  type ConsoleFunnelStep,
  type ConsolePurchaseRow,
  type ConsoleReferralRow,
  type ConsoleSnapshot,
  type ConsoleUserRow,
  type FeatureTile,
  type MissionControlPayload,
  type PnlLlmUsageInput,
  type PnlOrderInput,
  type PnlPeriod,
  type StaffPrincipal,
} from "@anka-ventures/expert-console";
import { PRODUCT_CATALOG, type ProductSku } from "@/lib/commerce/catalog";
import { listOpenErrorLogs, type ErrorLogRecord } from "@/lib/commerce/error-logs";
import { NOBITAX_REFERRAL_BONUS_MESSAGES } from "@/lib/commerce/referrals";
import { getRepository, resolvePgExecutor } from "@/lib/db";
import { listLlmUsageEventsSince } from "./usage-store";

const consoleCache = createSharedSnapshotCache(60_000);

export interface NobitaxMissionControlResponse extends MissionControlPayload {
  readonly system: {
    readonly environment: string;
    readonly workerHealthy: boolean;
    readonly workerLatencyMs: number | null;
    readonly legalDataAsOf: string;
    readonly versionSetId: string;
    readonly openRouterConfigured: boolean;
  };
}

/**
 * Resolves staff privileges for Mission Control (`/admin` and `/api/admin/console`).
 * - In production: fail-closed unless email matches `NOBITAX_ADMIN_EMAILS`.
 * - In local/dev (`NOBITAX_ENV=development` or `NODE_ENV !== "production"`): allows
 *   explicit `NOBITAX_ADMIN_EMAILS` OR dev accounts (`@nobitax.test` / local dev logins).
 */
export function resolveStaffPrincipal(account: {
  id: string;
  email: string | null;
  displayName: string;
  authUserId?: string | null;
  emailVerifiedAt?: string | null;
}): StaffPrincipal | null {
  // Public registrations may choose any email until they verify ownership.
  if (account.authUserId && !account.emailVerifiedAt) return null;
  const email = (account.email ?? "").trim().toLowerCase();
  const configured = (process.env.NOBITAX_ADMIN_EMAILS ?? "")
    .split(",")
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);

  if (email && configured.includes(email)) {
    return {
      accountId: account.id,
      email,
      displayName: account.displayName,
      role: "owner",
    };
  }

  const isDev =
    process.env.NOBITAX_ENV === "development" ||
    process.env.NODE_ENV !== "production";

  if (isDev && (configured.length === 0 || email.endsWith("@nobitax.test"))) {
    return {
      accountId: account.id,
      email: email || "dev@nobitax.test",
      displayName: account.displayName,
      role: "owner",
    };
  }

  return null;
}

async function probeWorkerHealth(): Promise<{ healthy: boolean; latencyMs: number | null }> {
  const base = (process.env.NOBITAX_WORKER_URL || "http://127.0.0.1:3101").replace(/\/+$/, "");
  const started = Date.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1_500);
    try {
      const res = await fetch(`${base}/health`, {
        signal: controller.signal,
        cache: "no-store",
      });
      return { healthy: res.ok, latencyMs: Date.now() - started };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return { healthy: false, latencyMs: null };
  }
}

function skuLabel(sku: string): string {
  const item = PRODUCT_CATALOG[sku as ProductSku];
  return item ? item.name : sku;
}

function errorLogToAttentionItem(log: ErrorLogRecord): AttentionItem {
  const severity: AttentionItem["severity"] =
    log.severity === "critical" || log.severity === "error"
      ? "critical"
      : log.severity === "warning"
        ? "warning"
        : "info";

  const isPaymentIncident =
    log.category === "payment" ||
    log.category === "payment_security" ||
    log.message.startsWith("orphan_payment:") ||
    log.message.startsWith("payment_") ||
    log.message.startsWith("purchase_") ||
    log.message.startsWith("payos_") ||
    log.message.startsWith("verified_payment_");

  const detailParts: string[] = [];
  if (log.route) detailParts.push(log.route);
  if (log.purchaseId) detailParts.push(`purchase=${log.purchaseId}`);
  const orderCode = log.contextJson.orderCode;
  if (orderCode) detailParts.push(`orderCode=${String(orderCode)}`);
  const errMsg = log.contextJson.error;
  if (errMsg) detailParts.push(String(errMsg).slice(0, 140));

  return {
    id: `err_${log.id}`,
    severity,
    category: isPaymentIncident ? "payment_uncertain" : "custom",
    title: isPaymentIncident
      ? `Sự cố thanh toán: ${log.message}`
      : `Sự cố hệ thống: ${log.message}`,
    detail:
      detailParts.length > 0
        ? detailParts.join(" · ")
        : `Trạng thái ${log.status} (${log.severity})`,
    accountId: log.accountId ?? undefined,
    createdAt: log.createdAt,
  };
}

export async function getNobitaxMissionControl(
  period: PnlPeriod,
  options: { bypassCache?: boolean } = {},
): Promise<NobitaxMissionControlResponse> {
  const cacheKey = `nobitax:console:${period}`;
  if (options.bypassCache) {
    consoleCache.invalidate(cacheKey);
  }
  return consoleCache.getOrLoad(cacheKey, () => loadMissionControlUncached(period));
}

async function loadMissionControlUncached(
  period: PnlPeriod,
): Promise<NobitaxMissionControlResponse> {
  const nowIso = new Date().toISOString();
  const todayVn = isoToLocalDay(nowIso, 420);
  const days = periodToDays(period);
  const sinceIso = new Date(Date.now() - (days + 1) * 86_400_000).toISOString();
  const weekAgoIso = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const todayStartIso = new Date(Date.now() - 24 * 3_600_000).toISOString();

  const repo = getRepository();
  const [activeVersion, worker, llmEvents, openErrorLogs] = await Promise.all([
    repo.getActiveVersion(),
    probeWorkerHealth(),
    listLlmUsageEventsSince(sinceIso),
    listOpenErrorLogs({ sinceIso: weekAgoIso, limit: 25 }),
  ]);

  const pg = resolvePgExecutor();
  const pnlLlmUsage: PnlLlmUsageInput[] = llmEvents.map((e) => ({
    model: e.model,
    purpose: e.purpose,
    promptTokens: e.promptTokens,
    completionTokens: e.completionTokens,
    cachedTokens: e.cachedTokens,
    costUsd: e.costUsd,
    costVnd: e.costVnd,
    accountId: e.accountId ?? undefined,
    occurredAt: e.createdAt,
  }));

  const llmCostTodayVnd = llmEvents
    .filter((e) => isoToLocalDay(e.createdAt, 420) === todayVn)
    .reduce((sum, e) => sum + e.costVnd, 0);

  if (!pg) {
    const emptyPnl = computePnlReport({
      period,
      nowIso,
      orders: [],
      llmUsage: pnlLlmUsage,
      fixedCosts: [{ id: "self-hosted", label: "Asus Dev Host", monthlyVnd: 0 }],
    });
    const attention: AttentionItem[] = [
      ...(worker.healthy
        ? []
        : [
            {
              id: "worker-unhealthy",
              severity: "warning" as const,
              category: "worker_health" as const,
              title: "Python worker (:3101) không phản hồi",
              detail:
                "Kiểm tra tiến trình nobitax-jobs để đảm bảo xuất Excel/PDF & OCR hoạt động.",
              createdAt: nowIso,
            },
          ]),
      ...openErrorLogs.map(errorLogToAttentionItem),
    ];

    return {
      appName: "Nobitax",
      snapshot: {
        generatedAt: nowIso,
        timezone: "Asia/Ho_Chi_Minh",
        windowStart: sinceIso,
        stats: {
          users: 0,
          newToday: 0,
          newThisWeek: 0,
          activeToday: 0,
          messagesToday: 0,
          paidUsersToday: 0,
          revenueTodayVnd: 0,
          paidTransactionsToday: 0,
          llmCostTodayVnd,
          grossMarginTodayVnd: -llmCostTodayVnd,
        },
        features: [
          { key: "chat", label: "Hỏi đáp Nobi", today: 0, total: 0, failed: 0, pending: 0 },
          { key: "deliverables", label: "Gói hồ sơ & Rà soát", today: 0, total: 0, failed: 0, pending: 0 },
        ],
        attentionCount: attention.length,
      },
      pnl: emptyPnl,
      attention,
      funnel: [],
      recentPurchases: [],
      recentUsers: [],
      referrals: [],
      system: {
        environment: process.env.NOBITAX_ENV || process.env.NODE_ENV || "development",
        workerHealthy: worker.healthy,
        workerLatencyMs: worker.latencyMs,
        legalDataAsOf: activeVersion.legalDataAsOf,
        versionSetId: activeVersion.versionSetId,
        openRouterConfigured: Boolean(process.env.OPENROUTER_API_KEY?.trim()),
      },
    };
  }

  const [
    accountStatsRes,
    turnStatsRes,
    deliverableStatsRes,
    purchasesRes,
    recentUsersRes,
    referralsRes,
    attentionTurnsRes,
    attentionDeliverablesRes,
    funnelRes,
  ] = await Promise.all([
    pg.query(
      `SELECT
         COUNT(*)::int AS total_users,
         COUNT(*) FILTER (WHERE created_at >= $1)::int AS new_today,
         COUNT(*) FILTER (WHERE created_at >= $2)::int AS new_week
       FROM accounts
       WHERE status = 'active'`,
      [todayStartIso, weekAgoIso],
    ),
    pg.query(
      `SELECT
         COUNT(*)::int AS total_turns,
         COUNT(*) FILTER (WHERE created_at >= $1)::int AS turns_today,
         COUNT(*) FILTER (WHERE status = 'failed' OR outcome = 'fallback')::int AS failed_turns,
         COUNT(*) FILTER (WHERE status = 'claimed')::int AS pending_turns,
         COUNT(DISTINCT account_id) FILTER (WHERE created_at >= $1)::int AS active_today
       FROM turns`,
      [todayStartIso],
    ),
    pg.query(
      `SELECT
         COUNT(*)::int AS total_runs,
         COUNT(*) FILTER (WHERE created_at >= $1)::int AS runs_today,
         COUNT(*) FILTER (WHERE status = 'failed')::int AS failed_runs,
         COUNT(*) FILTER (WHERE status IN ('queued', 'running', 'retrying', 'held_for_evidence'))::int AS pending_runs
       FROM deliverable_runs`,
      [todayStartIso],
    ),
    pg.query(
      `SELECT p.id, p.payos_order_code, p.account_id, p.sku, p.amount_vnd, p.status,
              p.created_at, p.paid_at, a.display_name, a.email
       FROM purchases p
       LEFT JOIN accounts a ON a.id = p.account_id
       WHERE p.created_at >= $1
       ORDER BY p.created_at DESC
       LIMIT 200`,
      [sinceIso],
    ),
    pg.query(
      `SELECT
         a.id,
         a.display_name,
         a.email,
         a.created_at,
         COALESCE((SELECT COUNT(*)::int FROM tax_entities e WHERE e.account_id = a.id), 0) AS entity_count,
         COALESCE((SELECT COUNT(*)::int FROM turns t WHERE t.account_id = a.id), 0) AS turn_count,
         COALESCE((SELECT SUM(delta)::int FROM message_ledger ml WHERE ml.account_id = a.id), 0) AS paid_balance,
         COALESCE((SELECT SUM(amount_vnd)::int FROM purchases p WHERE p.account_id = a.id AND p.status = 'paid'), 0) AS total_spent_vnd,
         EXISTS(
           SELECT 1 FROM consent_epochs ce
           WHERE ce.account_id = a.id AND ce.purpose = 'memory' AND ce.current_action = 'grant'
         ) AS memory_on,
         (SELECT MAX(t.created_at) FROM turns t WHERE t.account_id = a.id) AS last_active_at
       FROM accounts a
       WHERE a.status = 'active'
       ORDER BY a.created_at DESC
       LIMIT 30`,
    ),
    pg.query(
      `SELECT
         ra.referrer_account_id,
         COALESCE(a.display_name, 'Người dùng') AS referrer_name,
         COALESCE(rc.code, MAX(ra.code)) AS code,
         COUNT(*)::int AS referred_count,
         COUNT(*) FILTER (WHERE ra.rewarded)::int AS rewarded_count
       FROM referral_attributions ra
       LEFT JOIN accounts a ON a.id = ra.referrer_account_id
       LEFT JOIN referral_codes rc ON rc.account_id = ra.referrer_account_id
       GROUP BY ra.referrer_account_id, a.display_name, rc.code
       ORDER BY rewarded_count DESC, referred_count DESC
       LIMIT 25`,
    ),
    pg.query(
      `SELECT id, account_id, status, outcome, created_at
       FROM turns
       WHERE (status = 'failed' OR outcome = 'fallback') AND created_at >= $1
       ORDER BY created_at DESC
       LIMIT 10`,
      [todayStartIso],
    ),
    pg.query(
      `SELECT id, account_id, sku, status, updated_at
       FROM deliverable_runs
       WHERE status IN ('failed', 'held_for_evidence')
       ORDER BY updated_at DESC
       LIMIT 10`,
    ),
    pg.query(
      `SELECT
         (SELECT COUNT(*)::int FROM accounts WHERE status = 'active') AS signed_up,
         (SELECT COUNT(DISTINCT account_id)::int FROM consent_epochs WHERE purpose = 'core' AND current_action = 'grant') AS consented,
         (SELECT COUNT(DISTINCT account_id)::int FROM tax_entities) AS created_entity,
         (SELECT COUNT(DISTINCT account_id)::int FROM turns) AS asked_nobi,
         (SELECT COUNT(DISTINCT account_id)::int FROM purchases WHERE status = 'paid') AS paid_users`,
    ),
  ]);

  const pnlOrders: PnlOrderInput[] = [];
  const recentPurchases: ConsolePurchaseRow[] = [];
  let revenueTodayVnd = 0;
  let paidTransactionsToday = 0;
  const paidUsersTodaySet = new Set<string>();

  for (const row of purchasesRes.rows) {
    const statusRaw = String(row.status);
    const createdAt = new Date(String(row.created_at)).toISOString();
    const paidAt = row.paid_at ? new Date(String(row.paid_at)).toISOString() : null;
    const amountVnd = Number(row.amount_vnd ?? 0);
    const sku = String(row.sku);

    if (recentPurchases.length < 30) {
      recentPurchases.push({
        orderId: String(row.id),
        orderCode: row.payos_order_code ? String(row.payos_order_code) : undefined,
        accountId: String(row.account_id),
        userName: String(row.display_name || "Người dùng"),
        userEmail: String(row.email || ""),
        sku: skuLabel(sku),
        amountVnd,
        status:
          statusRaw === "paid" || statusRaw === "refunded" || statusRaw === "pending"
            ? statusRaw
            : "cancelled",
        createdAt,
        paidAt,
      });
    }

    if (statusRaw === "paid" || statusRaw === "refunded") {
      const occurredAt = paidAt ?? createdAt;
      pnlOrders.push({
        orderId: String(row.id),
        sku,
        skuLabel: skuLabel(sku),
        amountVnd,
        status: statusRaw,
        accountId: String(row.account_id),
        occurredAt,
      });
      if (statusRaw === "paid" && isoToLocalDay(occurredAt, 420) === todayVn) {
        revenueTodayVnd += amountVnd;
        paidTransactionsToday += 1;
        paidUsersTodaySet.add(String(row.account_id));
      }
    }
  }

  const pnl = computePnlReport({
    period,
    nowIso,
    orders: pnlOrders,
    llmUsage: pnlLlmUsage,
    fixedCosts: [{ id: "asus-dev", label: "Self-hosted Asus Ubuntu", monthlyVnd: 0 }],
  });

  const attention: AttentionItem[] = [];
  if (!worker.healthy) {
    attention.push({
      id: "worker-health",
      severity: "critical",
      category: "worker_health",
      title: "Python worker (:3101) không phản hồi",
      detail: "Xuất Excel/PDF & OCR cục bộ có thể bị gián đoạn cho tới khi worker hoạt động lại.",
      createdAt: nowIso,
    });
  }
  for (const log of openErrorLogs) {
    attention.push(errorLogToAttentionItem(log));
  }
  for (const d of attentionDeliverablesRes.rows) {
    attention.push({
      id: `del_${String(d.id)}`,
      severity: d.status === "failed" ? "critical" : "warning",
      category: "stuck_deliverable",
      title: `${skuLabel(String(d.sku))} · ${d.status === "failed" ? "Thất bại" : "Đang chờ chứng từ"}`,
      detail: `Run ${String(d.id)} của tài khoản ${String(d.account_id)}`,
      accountId: String(d.account_id),
      createdAt: new Date(String(d.updated_at)).toISOString(),
    });
  }
  for (const t of attentionTurnsRes.rows) {
    attention.push({
      id: `trn_${String(t.id)}`,
      severity: t.status === "failed" ? "warning" : "info",
      category: "failed_turn",
      title: t.outcome === "fallback" ? "Lượt hỏi trả fallback an toàn (0 phí)" : "Lượt hỏi lỗi xử lý",
      detail: `Turn ${String(t.id)} · trạng thái ${String(t.status)}`,
      accountId: String(t.account_id),
      createdAt: new Date(String(t.created_at)).toISOString(),
    });
  }

  const accStats = accountStatsRes.rows[0] ?? {};
  const trnStats = turnStatsRes.rows[0] ?? {};
  const delStats = deliverableStatsRes.rows[0] ?? {};
  const fRow = funnelRes.rows[0] ?? {};

  const funnelCounts = [
    { id: "signed_up", label: "1. Đăng ký tài khoản", count: Number(fRow.signed_up ?? 0) },
    { id: "consented", label: "2. Đồng thuận cơ bản (PDPD)", count: Number(fRow.consented ?? 0) },
    { id: "created_entity", label: "3. Tạo hồ sơ thuế", count: Number(fRow.created_entity ?? 0) },
    { id: "asked_nobi", label: "4. Đã hỏi Nobi", count: Number(fRow.asked_nobi ?? 0) },
    { id: "paid_users", label: "5. Khách hàng trả phí", count: Number(fRow.paid_users ?? 0) },
  ];
  const funnel: ConsoleFunnelStep[] = funnelCounts.map((step, idx) => {
    const prev = idx > 0 ? funnelCounts[idx - 1]!.count : 0;
    return {
      ...step,
      conversionFromPrevPct:
        idx === 0 || prev <= 0 ? null : Number(((step.count / prev) * 100).toFixed(1)),
    };
  });

  const features: FeatureTile[] = [
    {
      key: "chat",
      label: "Hỏi đáp Nobi (LC2)",
      today: Number(trnStats.turns_today ?? 0),
      total: Number(trnStats.total_turns ?? 0),
      failed: Number(trnStats.failed_turns ?? 0),
      pending: Number(trnStats.pending_turns ?? 0),
    },
    {
      key: "deliverables",
      label: "Gói Rà soát & Hồ sơ thuế",
      today: Number(delStats.runs_today ?? 0),
      total: Number(delStats.total_runs ?? 0),
      failed: Number(delStats.failed_runs ?? 0),
      pending: Number(delStats.pending_runs ?? 0),
    },
  ];

  const snapshot: ConsoleSnapshot = {
    generatedAt: nowIso,
    timezone: "Asia/Ho_Chi_Minh",
    windowStart: sinceIso,
    stats: {
      users: Number(accStats.total_users ?? 0),
      newToday: Number(accStats.new_today ?? 0),
      newThisWeek: Number(accStats.new_week ?? 0),
      activeToday: Number(trnStats.active_today ?? 0),
      messagesToday: Number(trnStats.turns_today ?? 0),
      paidUsersToday: paidUsersTodaySet.size,
      revenueTodayVnd,
      paidTransactionsToday,
      llmCostTodayVnd,
      grossMarginTodayVnd: revenueTodayVnd - llmCostTodayVnd,
    },
    features,
    attentionCount: attention.length,
  };

  const recentUsers: ConsoleUserRow[] = recentUsersRes.rows.map((u) => ({
    accountId: String(u.id),
    displayName: String(u.display_name || "Người dùng"),
    email: String(u.email || ""),
    createdAt: new Date(String(u.created_at)).toISOString(),
    entityCount: Number(u.entity_count ?? 0),
    turnCount: Number(u.turn_count ?? 0),
    paidBalance: Math.max(0, Number(u.paid_balance ?? 0)),
    totalSpentVnd: Number(u.total_spent_vnd ?? 0),
    memoryConsentOn: Boolean(u.memory_on),
    lastActiveAt: u.last_active_at ? new Date(String(u.last_active_at)).toISOString() : null,
  }));

  const referrals: ConsoleReferralRow[] = referralsRes.rows.map((r) => ({
    referrerAccountId: String(r.referrer_account_id),
    referrerName: String(r.referrer_name || "Người dùng"),
    referralCode: String(r.code || ""),
    referredCount: Number(r.referred_count ?? 0),
    rewardedCount: Number(r.rewarded_count ?? 0),
    bonusMessagesGranted: Number(r.rewarded_count ?? 0) * NOBITAX_REFERRAL_BONUS_MESSAGES,
  }));

  return {
    appName: "Nobitax",
    snapshot,
    pnl,
    attention,
    funnel,
    recentPurchases,
    recentUsers,
    referrals,
    system: {
      environment: process.env.NOBITAX_ENV || process.env.NODE_ENV || "development",
      workerHealthy: worker.healthy,
      workerLatencyMs: worker.latencyMs,
      legalDataAsOf: activeVersion.legalDataAsOf,
      versionSetId: activeVersion.versionSetId,
      openRouterConfigured: Boolean(process.env.OPENROUTER_API_KEY?.trim()),
    },
  };
}
