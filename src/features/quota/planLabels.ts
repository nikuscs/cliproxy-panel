import type { TFunction } from 'i18next';
import type {
  AntigravityQuotaState,
  AntigravityQuotaSubscription,
  ClaudeQuotaState,
  CodexQuotaState,
  DevinQuotaState,
  MetaQuotaState,
  PluginQuotaState,
  XaiQuotaState,
} from '@/types';
import {
  normalizePlanType,
  PREMIUM_CODEX_PLAN_TYPES,
  resolveCodexPlanType,
  resolveCodexSubscriptionActiveUntil,
  resolveResetMs,
} from '@/utils/quota';
import type { QuotaFileEntry } from './logic';
import type { QuotaCardState } from './providers';

export const getCodexPlanLabel = (t: TFunction, pt?: string | null): string | null => {
  const normalized = normalizePlanType(pt);
  if (!normalized) return null;
  if (normalized === 'self_serve_business_prolite') {
    return t('codex_quota.plan_business_premium');
  }
  if (normalized === 'pro') return t('codex_quota.plan_pro');
  if (PREMIUM_CODEX_PLAN_TYPES.has(normalized) && normalized !== 'pro') {
    return t('codex_quota.plan_prolite');
  }
  if (normalized === 'plus') return t('codex_quota.plan_plus');
  if (normalized === 'team') return t('codex_quota.plan_team');
  if (normalized === 'free') return t('codex_quota.plan_free');
  // Older caches may contain raw ID tokens in the plan field.
  return /^[a-z][a-z0-9_ -]{0,39}$/.test(normalized) ? pt || normalized : null;
};

export const getAntigravityPlanLabel = (
  subscription: AntigravityQuotaSubscription | null | undefined,
  t: TFunction
): string | null => {
  if (!subscription) return null;
  if (subscription.plan === 'free') return t('antigravity_subscription.plan_free');
  if (subscription.plan === 'pro') return t('antigravity_subscription.plan_pro');
  if (subscription.plan === 'ultra') return t('antigravity_subscription.plan_ultra');
  if (subscription.plan === 'ultra-lite') return t('antigravity_subscription.plan_ultra_lite');
  return (
    subscription.tierName ||
    subscription.tierId ||
    (subscription.plan === 'unknown' ? t('antigravity_subscription.plan_unknown') : null)
  );
};

/** Read plan metadata from the same fields as the provider cards. Never use file.account. */
export function accountSubscription(t: TFunction, entry: QuotaFileEntry, quota?: QuotaCardState) {
  const { type, file } = entry;
  let plan: string | null | undefined;
  let endsAt: number | null = null;
  switch (type) {
    case 'codex': {
      const codex = quota as CodexQuotaState | undefined;
      plan = getCodexPlanLabel(t, codex?.planType ?? resolveCodexPlanType(file));
      endsAt = resolveResetMs([
        codex?.subscriptionActiveUntil ?? resolveCodexSubscriptionActiveUntil(file),
      ]);
      break;
    }
    case 'claude': {
      const key = (quota as ClaudeQuotaState | undefined)?.planType;
      if (key) plan = t('claude_quota.' + key, key);
      break;
    }
    case 'devin': {
      const devin = quota as DevinQuotaState | undefined;
      plan = devin?.plan;
      endsAt = devin?.planEndMs ?? null;
      break;
    }
    case 'meta':
      plan = (quota as MetaQuotaState | undefined)?.data?.planName;
      break;
    case 'xai': {
      const billing = (quota as XaiQuotaState | undefined)?.billing;
      plan = billing?.planLabel ?? (billing?.planType === 'paid' ? t('xai_quota.plan_paid') : null);
      break;
    }
    case 'antigravity':
    case 'plugin': {
      const sub = (quota as PluginQuotaState | undefined)?.subscription;
      plan =
        type === 'antigravity'
          ? getAntigravityPlanLabel(sub, t)
          : sub?.tierName || sub?.plan || sub?.tierId;
      break;
    }
  }
  return { plan, endsAt };
}

/**
 * Allowance of a plan relative to the provider's base plan (Plus/Team, Pro).
 * Published multipliers only: Codex Pro 100 and Business Premium 5x, Pro 200
 * 20x; Claude Max 5x/20x; Google AI Ultra 5x/20x of Pro. Null when unknown.
 */
const PLAN_WEIGHTS: Partial<Record<QuotaFileEntry['type'], Record<string, number>>> = {
  codex: {
    plus: 1,
    team: 1,
    business: 1,
    prolite: 5,
    'pro-lite': 5,
    pro_lite: 5,
    self_serve_business_prolite: 5,
    pro: 20,
  },
  claude: { plan_pro: 1, plan_team: 1, plan_max5: 5, plan_max20: 20 },
  antigravity: { pro: 1, 'ultra-lite': 5, ultra: 20 },
};

export function planWeight(entry: QuotaFileEntry, quota?: unknown): number | null {
  const table = PLAN_WEIGHTS[entry.type];
  if (!table) return null;
  let plan: string | null | undefined;
  if (entry.type === 'codex') {
    plan = normalizePlanType(
      (quota as CodexQuotaState | undefined)?.planType ?? resolveCodexPlanType(entry.file)
    );
  } else if (entry.type === 'claude') {
    plan = (quota as ClaudeQuotaState | undefined)?.planType;
  } else {
    plan = (quota as AntigravityQuotaState | undefined)?.subscription?.plan;
  }
  return plan ? (table[plan] ?? null) : null;
}
