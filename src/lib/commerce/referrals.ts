import {
  DEFAULT_REFERRAL_BONUS_MESSAGES,
  buildReferralInviteLink,
  buildReferralSummary,
  claimReferral,
  deriveReferralCode,
  type ClaimReferralResult,
  type ReferralEntryView,
  type ReferralHost,
  type ReferralSummaryView,
} from "@anka-ventures/expert-commerce";
import { getRepository, resolvePgExecutor } from "@/lib/db";
import { grantMessagesOnceAsync } from "./ledger";

export const NOBITAX_REFERRAL_PREFIX = "NOBI";
export const NOBITAX_REFERRAL_SALT = "nobitax-ref-v1";
export const NOBITAX_REFERRAL_BONUS_MESSAGES = DEFAULT_REFERRAL_BONUS_MESSAGES;

interface MemReferralState {
  codeToAccountId: Map<string, string>;
  accountIdToCode: Map<string, string>;
  attributionsByReferee: Map<string, { referrerAccountId: string; entry: ReferralEntryView }>;
}

declare global {
  var __nobitaxSdkReferralState: MemReferralState | undefined;
}

function getMemState(): MemReferralState {
  if (!globalThis.__nobitaxSdkReferralState) {
    globalThis.__nobitaxSdkReferralState = {
      codeToAccountId: new Map(),
      accountIdToCode: new Map(),
      attributionsByReferee: new Map(),
    };
  }
  return globalThis.__nobitaxSdkReferralState;
}

export async function ensureAccountReferralCode(accountId: string): Promise<string> {
  const code = await deriveReferralCode(accountId, {
    prefix: NOBITAX_REFERRAL_PREFIX,
    salt: NOBITAX_REFERRAL_SALT,
    length: 6,
  });

  const pg = resolvePgExecutor();
  if (!pg) {
    const state = getMemState();
    state.codeToAccountId.set(code, accountId);
    state.accountIdToCode.set(accountId, code);
    return code;
  }

  await pg.query(
    `INSERT INTO referral_codes (account_id, code)
     VALUES ($1, $2)
     ON CONFLICT (account_id) DO NOTHING`,
    [accountId, code],
  );
  const existing = await pg.query(
    `SELECT code FROM referral_codes WHERE account_id = $1`,
    [accountId],
  );
  return existing.rows[0]?.code ? String(existing.rows[0].code) : code;
}

export async function getAccountReferralSummary(
  accountId: string,
  origin: string,
): Promise<ReferralSummaryView> {
  const referralCode = await ensureAccountReferralCode(accountId);
  const inviteLink = buildReferralInviteLink(origin, referralCode);

  const pg = resolvePgExecutor();
  let entries: ReferralEntryView[] = [];
  if (!pg) {
    const state = getMemState();
    entries = [...state.attributionsByReferee.values()]
      .filter((row) => row.referrerAccountId === accountId)
      .map((row) => row.entry);
  } else {
    const res = await pg.query(
      `SELECT referee_account_id, referee_display_name, rewarded, created_at
       FROM referral_attributions
       WHERE referrer_account_id = $1
       ORDER BY created_at DESC`,
      [accountId],
    );
    entries = res.rows.map((r) => ({
      refereeAccountId: String(r.referee_account_id),
      displayName: String(r.referee_display_name || "Người dùng"),
      rewarded: Boolean(r.rewarded),
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
  }

  return buildReferralSummary({
    referralCode,
    inviteLink,
    bonusMessages: NOBITAX_REFERRAL_BONUS_MESSAGES,
    entries,
  });
}

function buildReferralHost(): ReferralHost {
  const repo = getRepository();
  const pg = resolvePgExecutor();

  return {
    async resolveReferrerByCode(code) {
      if (!pg) {
        return getMemState().codeToAccountId.get(code) ?? null;
      }
      const res = await pg.query(
        `SELECT account_id FROM referral_codes WHERE code = $1`,
        [code],
      );
      return res.rows[0]?.account_id ? String(res.rows[0].account_id) : null;
    },

    async getExistingReferrerForReferee(refereeAccountId) {
      if (!pg) {
        return (
          getMemState().attributionsByReferee.get(refereeAccountId)
            ?.referrerAccountId ?? null
        );
      }
      const res = await pg.query(
        `SELECT referrer_account_id FROM referral_attributions WHERE referee_account_id = $1`,
        [refereeAccountId],
      );
      return res.rows[0]?.referrer_account_id
        ? String(res.rows[0].referrer_account_id)
        : null;
    },

    async recordAttribution(input) {
      if (!pg) {
        const state = getMemState();
        if (state.attributionsByReferee.has(input.refereeAccountId)) {
          return { recorded: false };
        }
        state.attributionsByReferee.set(input.refereeAccountId, {
          referrerAccountId: input.referrerAccountId,
          entry: {
            refereeAccountId: input.refereeAccountId,
            displayName: input.refereeDisplayName,
            rewarded: false,
            createdAt: input.createdAt,
          },
        });
        return { recorded: true };
      }

      const res = await pg.query(
        `INSERT INTO referral_attributions
           (referee_account_id, referrer_account_id, referee_display_name, code, rewarded, created_at)
         VALUES ($1, $2, $3, $4, FALSE, $5)
         ON CONFLICT (referee_account_id) DO NOTHING
         RETURNING referee_account_id`,
        [
          input.refereeAccountId,
          input.referrerAccountId,
          input.refereeDisplayName,
          input.code,
          input.createdAt,
        ],
      );
      return { recorded: (res.rowCount ?? 0) > 0 };
    },

    async grantBonusMessages(input) {
      const grant = await grantMessagesOnceAsync(
        {
          accountId: input.referrerAccountId,
          amount: input.amount,
          sourceKind: "bonus",
          sourceRef: input.sourceRef,
          expiresAt: null,
        },
        repo,
      );
      return { granted: grant.granted };
    },

    async markAttributionRewarded(input) {
      if (!pg) {
        const rec = getMemState().attributionsByReferee.get(
          input.refereeAccountId,
        );
        if (rec) {
          rec.entry = { ...rec.entry, rewarded: input.rewarded };
        }
        return;
      }
      await pg.query(
        `UPDATE referral_attributions
         SET rewarded = $2
         WHERE referee_account_id = $1`,
        [input.refereeAccountId, input.rewarded],
      );
    },
  };
}

export async function claimNobitaxReferral(input: {
  code: string;
  refereeAccountId: string;
  refereeDisplayName: string;
}): Promise<ClaimReferralResult> {
  return claimReferral(
    {
      code: input.code,
      refereeAccountId: input.refereeAccountId,
      refereeDisplayName: input.refereeDisplayName,
      bonusMessages: NOBITAX_REFERRAL_BONUS_MESSAGES,
    },
    buildReferralHost(),
  );
}
