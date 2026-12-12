import crypto from 'node:crypto';
import type { AuditPulseStore } from '../db.js';
import type {
  EvaluationRun,
  NotificationDeliveryRecord,
  NotificationEventType,
  NotificationSettings,
} from '../types.js';

const META_KEY = 'notification_settings';
const DEDUP_WINDOW_MS = 60 * 60 * 1000; // 동일 이벤트 1시간 중복 억제

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  enabled: false,
  channelType: 'SLACK',
  webhookUrl: '',
  events: {
    EVIDENCE_EXPIRING: true,
    LAW_AMENDMENT: true,
    AGENT_OFFLINE: true,
    EVALUATION_REGRESSION: true,
    SCHEDULED_REPORT: true,
  },
  scheduledReportIntervalHours: 24,
  lastScheduledReportAt: null,
};

export function loadNotificationSettings(store: AuditPulseStore): NotificationSettings {
  const raw = store.getMeta(META_KEY, '');
  if (!raw) {
    const envUrl = process.env.ALERT_WEBHOOK_URL?.trim() || '';
    const envChannel = process.env.ALERT_CHANNEL_TYPE === 'WEBHOOK' ? 'WEBHOOK' : 'SLACK';
    return {
      ...DEFAULT_NOTIFICATION_SETTINGS,
      enabled: Boolean(envUrl),
      channelType: envChannel,
      webhookUrl: envUrl,
    };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<NotificationSettings>;
    return {
      ...DEFAULT_NOTIFICATION_SETTINGS,
      ...parsed,
      events: {
        ...DEFAULT_NOTIFICATION_SETTINGS.events,
        ...(parsed.events ?? {}),
      },
    };
  } catch {
    return { ...DEFAULT_NOTIFICATION_SETTINGS };
  }
}

export function saveNotificationSettings(
  store: AuditPulseStore,
  patch: Partial<NotificationSettings>,
): NotificationSettings {
  const current = loadNotificationSettings(store);
  const nextUrl = patch.webhookUrl !== undefined ? patch.webhookUrl.trim() : current.webhookUrl;
  if (nextUrl && !/^https?:\/\/.+/.test(nextUrl)) {
    throw new Error('Webhook URL은 http:// 또는 https:// 로 시작해야 합니다.');
  }
  const intervalHours =
    patch.scheduledReportIntervalHours !== undefined
      ? Math.max(0, Math.min(720, Math.floor(Number(patch.scheduledReportIntervalHours) || 0)))
      : current.scheduledReportIntervalHours;

  const next: NotificationSettings = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled,
    channelType: patch.channelType === 'WEBHOOK' ? 'WEBHOOK' : patch.channelType === 'SLACK' ? 'SLACK' : current.channelType,
    webhookUrl: nextUrl,
    events: {
      ...current.events,
      ...(patch.events ?? {}),
    },
    scheduledReportIntervalHours: intervalHours,
    lastScheduledReportAt:
      patch.lastScheduledReportAt !== undefined ? patch.lastScheduledReportAt : current.lastScheduledReportAt,
  };
  store.setMeta(META_KEY, JSON.stringify(next));
  return next;
}

export function maskWebhookUrl(url: string): string {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    const tail = parsed.pathname.length > 10 ? `${parsed.pathname.slice(0, 8)}***${parsed.pathname.slice(-4)}` : '***';
    return `${parsed.origin}${tail}`;
  } catch {
    return '***';
  }
}

export function buildNotificationPayload(params: {
  channelType: NotificationSettings['channelType'];
  eventType: NotificationEventType;
  title: string;
  summary: string;
  details: string[];
  timestamp: string;
}): Record<string, unknown> {
  if (params.channelType === 'SLACK') {
    const bulletText = params.details.length > 0 ? `\n${params.details.map((d) => `• ${d}`).join('\n')}` : '';
    return {
      text: `[AuditPulse ISMS-P] ${params.title}`,
      blocks: [
        {
          type: 'header',
          text: { type: 'plain_text', text: `[AuditPulse ISMS-P] ${params.title}` },
        },
        {
          type: 'section',
          text: { type: 'mrkdwn', text: `${params.summary}${bulletText}` },
        },
        {
          type: 'context',
          elements: [
            { type: 'mrkdwn', text: `이벤트: \`${params.eventType}\` | 시각: ${params.timestamp}` },
          ],
        },
      ],
    };
  }

  return {
    service: 'AuditPulse-ISMS-P',
    eventType: params.eventType,
    title: params.title,
    summary: params.summary,
    details: params.details,
    timestamp: params.timestamp,
  };
}

export class NotificationDispatcher {
  private readonly recentFingerprints = new Map<string, number>();

  constructor(private readonly store: AuditPulseStore) {}

  public async dispatch(params: {
    eventType: NotificationEventType;
    title: string;
    summary: string;
    details?: string[];
    force?: boolean;
    dedupKey?: string;
    fetchImpl?: typeof fetch;
  }): Promise<NotificationDeliveryRecord | null> {
    const settings = loadNotificationSettings(this.store);
    if (!params.force) {
      if (!settings.enabled) return null;
      if (params.eventType !== 'TEST' && !settings.events[params.eventType]) return null;
    }

    if (params.dedupKey && !params.force) {
      const prev = this.recentFingerprints.get(params.dedupKey);
      if (prev && Date.now() - prev < DEDUP_WINDOW_MS) {
        return null;
      }
      this.recentFingerprints.set(params.dedupKey, Date.now());
    }

    const now = new Date().toISOString();
    const id = `ntf-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
    const details = params.details ?? [];
    const payload = buildNotificationPayload({
      channelType: settings.channelType,
      eventType: params.eventType,
      title: params.title,
      summary: params.summary,
      details,
      timestamp: now,
    });

    if (!settings.webhookUrl) {
      const record: NotificationDeliveryRecord = {
        id,
        eventType: params.eventType,
        channelType: settings.channelType,
        title: params.title,
        summary: params.summary,
        status: 'DRY_RUN',
        httpStatus: null,
        errorMessage: 'Webhook URL 미설정 (로컬 DRY_RUN 기록)',
        sentAt: now,
      };
      this.store.saveNotificationDelivery(record);
      return record;
    }

    const doFetch = params.fetchImpl ?? fetch;
    try {
      const res = await doFetch(settings.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      });
      const record: NotificationDeliveryRecord = {
        id,
        eventType: params.eventType,
        channelType: settings.channelType,
        title: params.title,
        summary: params.summary,
        status: res.ok ? 'SENT' : 'FAILED',
        httpStatus: res.status,
        errorMessage: res.ok ? null : `HTTP ${res.status}`,
        sentAt: now,
      };
      this.store.saveNotificationDelivery(record);
      return record;
    } catch (err) {
      const record: NotificationDeliveryRecord = {
        id,
        eventType: params.eventType,
        channelType: settings.channelType,
        title: params.title,
        summary: params.summary,
        status: 'FAILED',
        httpStatus: null,
        errorMessage: (err as Error).message,
        sentAt: now,
      };
      this.store.saveNotificationDelivery(record);
      return record;
    }
  }

  public async notifyFromEvaluation(evaluation: EvaluationRun): Promise<void> {
    // 1. 증적 만료 임박 (WARN) 알림
    const warnItems = evaluation.results.filter((r) => r.status === 'WARN');
    if (warnItems.length > 0) {
      await this.dispatch({
        eventType: 'EVIDENCE_EXPIRING',
        title: `증적 유효기간 만료 임박 (${warnItems.length}건)`,
        summary: `${evaluation.companyName} 평가(${evaluation.id})에서 D-30 이내 갱신이 필요한 증적이 감지되었습니다.`,
        details: warnItems.slice(0, 5).map((w) => `[${w.ismspControlCode}] ${w.title} — ${w.reason}`),
        dedupKey: `warn:${warnItems.map((w) => w.ruleId).sort().join(',')}`,
      });
    }

    // 2. 준수율 하락 (회귀) 알림
    if (evaluation.summary.deltaRate !== null && evaluation.summary.deltaRate < 0) {
      await this.dispatch({
        eventType: 'EVALUATION_REGRESSION',
        title: `ISMS-P 준수율 하락 (${evaluation.summary.complianceRate}%, ${evaluation.summary.deltaRate}%p)`,
        summary: `직전 평가 대비 준수율이 하락했습니다. 미충족 ${evaluation.summary.failCount + evaluation.summary.partialCount}건, 판정불가 ${evaluation.summary.unknownCount ?? 0}건.`,
        details: evaluation.results
          .filter((r) => r.status === 'FAIL' || r.status === 'PARTIAL')
          .slice(0, 5)
          .map((f) => `[${f.severity}] (${f.ismspControlCode}) ${f.title}`),
        dedupKey: `regress:${evaluation.id}`,
      });
    }

    // 3. 정기 리포트 요약 자동 발송 (설정된 시간 주기 도달 시)
    const settings = loadNotificationSettings(this.store);
    if (settings.enabled && settings.events.SCHEDULED_REPORT && settings.scheduledReportIntervalHours > 0) {
      const lastMs = settings.lastScheduledReportAt ? Date.parse(settings.lastScheduledReportAt) : 0;
      const intervalMs = settings.scheduledReportIntervalHours * 60 * 60 * 1000;
      if (!lastMs || Date.now() - lastMs >= intervalMs) {
        await this.sendEvaluationSummaryReport(evaluation, false);
      }
    }
  }

  public async sendEvaluationSummaryReport(
    evaluation: EvaluationRun,
    force = true,
    fetchImpl?: typeof fetch,
  ): Promise<NotificationDeliveryRecord | null> {
    const s = evaluation.summary;
    const record = await this.dispatch({
      eventType: 'SCHEDULED_REPORT',
      title: `정기 ISMS-P 준수 리포트 — 종합 준수율 ${s.complianceRate}%`,
      summary: `대상: ${evaluation.companyName} | 평가 ID: ${evaluation.id} | 충족 ${s.passCount} · 임박 ${s.warnCount} · 미충족 ${s.failCount + s.partialCount} · 판정불가 ${s.unknownCount ?? 0}`,
      details: s.domainSummaries.map(
        (d) => `${d.domain}: ${d.complianceRate}% (충족 ${d.pass}, 임박 ${d.warn}, 미충족 ${d.fail + d.partial})`,
      ),
      force,
      fetchImpl,
    });
    if (record) {
      saveNotificationSettings(this.store, { lastScheduledReportAt: record.sentAt });
    }
    return record;
  }
}
