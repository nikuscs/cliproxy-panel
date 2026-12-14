import { useTranslation } from 'react-i18next';
import { IconEye, IconEyeOff, IconRefreshCw } from '@/components/ui/icons';
import { useCountUp } from '@/hooks/motion';
import { QUOTA_DISPLAY_MODES, type QuotaDisplayMode } from '../meterDisplay';
import styles from './QuotaHeader.module.scss';

export type QuotaHeaderProps = {
  totalCount: number;
  loadedCount: number;
  attentionCount: number;
  refreshing: boolean;
  disableControls: boolean;
  showEmails: boolean;
  onToggleEmails: () => void;
  displayMode: QuotaDisplayMode;
  onDisplayModeChange: (mode: QuotaDisplayMode) => void;
  /** The used/left switch only matters where meters are shown. */
  showDisplayMode?: boolean;
  onRefreshAll: () => void;
};

/**
 * 额度页头部：标题领衔 + ▍mono 遥测 meta 行 + 墨色药丸「刷新全部」。
 * 与凭证库头部同语汇（无 eyebrow —— ▍游标挂在 meta 行开头）。
 *
 * 入场：三处 `data-reveal` 交给页面壳的 useRevealGroup 统一编排
 * （标题 0ms → meta 70ms → 动作 140ms → tabs 210ms）。
 */
export function QuotaHeader(props: QuotaHeaderProps) {
  const {
    totalCount,
    loadedCount,
    attentionCount,
    refreshing,
    disableControls,
    showEmails,
    onToggleEmails,
    displayMode,
    onDisplayModeChange,
    showDisplayMode = true,
    onRefreshAll,
  } = props;
  const { t } = useTranslation();
  // 批量结果陆续落地时，「已加载」是页面上唯一滚动的数字
  const displayLoadedCount = useCountUp(loadedCount);

  const privacyLabel = t(
    showEmails ? 'quota_management.hide_emails' : 'quota_management.show_emails'
  );
  const refreshLabel = t('quota_management.refresh_all_credentials');
  return (
    <header className={styles.header} data-overview={!showDisplayMode || undefined}>
      <div className={styles.copy}>
        <h1 className={styles.title} data-reveal>
          {t('quota_management.title')}
        </h1>
        <p className={styles.meta} data-reveal>
          <span className={styles.metaTotal}>
            {t('quota_management.meta_credentials', { count: totalCount })}
          </span>
          <span className={styles.metaDot} aria-hidden="true">
            ·
          </span>
          <span className={loadedCount > 0 ? styles.metaLoaded : styles.metaMuted}>
            {t('quota_management.meta_loaded', { count: displayLoadedCount })}
          </span>
          {attentionCount > 0 && (
            <>
              <span className={styles.metaDot} aria-hidden="true">
                ·
              </span>
              <span className={styles.metaAttention}>
                {t('quota_management.meta_attention', { count: attentionCount })}
              </span>
            </>
          )}
        </p>
      </div>
      <div className={styles.actions} data-reveal>
        {showDisplayMode && (
          <div
            className={styles.segmented}
            role="group"
            aria-label={t('quota_management.display_label')}
          >
            {QUOTA_DISPLAY_MODES.map((mode) => (
              <button
                key={mode}
                type="button"
                className={`${styles.segment} ${mode === displayMode ? styles.segmentActive : ''}`}
                aria-pressed={mode === displayMode}
                onClick={() => onDisplayModeChange(mode)}
              >
                {t(`quota_management.display_${mode}`)}
              </button>
            ))}
          </div>
        )}
        <button
          type="button"
          className={styles.secondaryAction}
          onClick={onToggleEmails}
          title={privacyLabel}
          aria-label={privacyLabel}
          aria-pressed={showEmails}
        >
          {showEmails ? (
            <IconEyeOff className={styles.eye} size={16} />
          ) : (
            <IconEye className={styles.eye} size={16} />
          )}
          <span>{privacyLabel}</span>
        </button>
        <button
          type="button"
          className={styles.primaryAction}
          onClick={onRefreshAll}
          aria-label={refreshLabel}
          title={refreshLabel}
          disabled={disableControls || refreshing}
        >
          <IconRefreshCw size={14} className={refreshing ? styles.spinning : undefined} />
          <span>{refreshLabel}</span>
        </button>
      </div>
    </header>
  );
}
