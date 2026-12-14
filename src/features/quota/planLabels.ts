import type { TFunction } from 'i18next';
import type {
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
