import crypto from 'node:crypto';
import http from 'node:http';
import { CollectorSkip, type AgentObservationInput, type Collector } from '../collect.js';

export type ReceiverEventSource = 'edr' | 'mdm' | 'vpn' | 'patch' | 'scm';

export interface NormalizedEventRecord {
  source: ReceiverEventSource;
  /** 원문 호스트/기기명 대신 해시된 식별자만 메모리에 보관(PII·민감자산명 비보존) */
  entityHash: string;
  observedAtMs: number;
  compliant: boolean;
}

export interface SourceSummary {
  source: ReceiverEventSource;
  entityCount: number;
  compliantCount: number;
  nonCompliantCount: number;
  latestEventAt: string;
  allCompliant: boolean;
}

const VALID_SOURCES = new Set<ReceiverEventSource>(['edr', 'mdm', 'vpn', 'patch', 'scm']);
const MAX_ENTITIES_PER_SOURCE = 10_000;
const MAX_BODY_BYTES = 256 * 1024;

function asBool(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v === 1 ? true : v === 0 ? false : undefined;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (['true', '1', 'y', 'yes', 'ok', 'pass', 'enabled', 'on'].includes(s)) return true;
    if (['false', '0', 'n', 'no', 'fail', 'disabled', 'off'].includes(s)) return false;
  }
  return undefined;
}

function asNum(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function pick(obj: Record<string, unknown>, ...keys: string[]): unknown {
  const nested =
    obj.metrics && typeof obj.metrics === 'object' && !Array.isArray(obj.metrics)
      ? (obj.metrics as Record<string, unknown>)
      : undefined;
  for (const k of keys) {
    if (nested && k in nested && nested[k] !== undefined) return nested[k];
    if (k in obj && obj[k] !== undefined) return obj[k];
  }
  return undefined;
}

function hashEntity(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf-8').digest('hex').slice(0, 16);
}

/**
 * 외부 보안 솔루션(EDR/MDM/VPN/패치/SCM)이 보낸 JSON 이벤트를 최소 정형 레코드로 정규화한다.
 * 개인정보·원문 로그 본문은 버리고 준수 여부(boolean)와 해시 식별자만 추출한다.
 */
export function normalizeSecurityEvent(raw: unknown, nowMs = Date.now()): NormalizedEventRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const rawSource = String(obj.source ?? obj.type ?? '')
    .trim()
    .toLowerCase();
  const sourceAlias = rawSource === 'ci' || rawSource === 'github' || rawSource === 'gitlab' ? 'scm' : rawSource;
  if (!VALID_SOURCES.has(sourceAlias as ReceiverEventSource)) return null;
  const source = sourceAlias as ReceiverEventSource;

  const rawEntity = String(
    obj.entityId ?? obj.deviceId ?? obj.device_id ?? obj.host ?? obj.hostname ?? obj.repo ?? 'default',
  ).trim();
  const entityHash = hashEntity(`${source}:${rawEntity || 'default'}`);

  const rawTs = obj.timestamp ?? obj.observedAt ?? obj.observed_at;
  const parsedTs = rawTs !== undefined && rawTs !== null ? Date.parse(String(rawTs)) : nowMs;
  const observedAtMs = Number.isNaN(parsedTs) ? nowMs : parsedTs;

  const explicitCompliant = asBool(pick(obj, 'compliant', 'ok', 'passed'));
  let compliant: boolean | undefined = explicitCompliant;

  if (compliant === undefined) {
    switch (source) {
      case 'edr': {
        const rt = asBool(pick(obj, 'realtimeProtection', 'realtime_protection', 'realtimeEnabled', 'realtime_enabled'));
        const age = asNum(pick(obj, 'signatureAgeHours', 'signature_age_hours', 'sigAgeHours', 'sig_age_hours'));
        if (rt === undefined && age === undefined) return null;
        compliant = (rt ?? true) && (age ?? 0) <= 24;
        break;
      }
      case 'mdm': {
        const enc = asBool(pick(obj, 'diskEncrypted', 'disk_encrypted', 'filevaultEnabled', 'bitlockerEnabled'));
        const mdm = asBool(pick(obj, 'mdmManaged', 'mdm_managed', 'mdmEnrolled', 'mdm_enrolled'));
        if (enc === undefined && mdm === undefined) return null;
        compliant = (enc ?? true) && (mdm ?? true);
        break;
      }
      case 'vpn': {
        const mfa = asBool(pick(obj, 'mfaVerified', 'mfa_verified', 'mfaEnabled', 'mfa_enabled'));
        if (mfa === undefined) return null;
        compliant = mfa;
        break;
      }
      case 'patch': {
        const overdue = asNum(pick(obj, 'criticalOverdueCount', 'critical_overdue_count', 'overdueCritical'));
        if (overdue === undefined) return null;
        compliant = overdue <= 0;
        break;
      }
      case 'scm': {
        const sec = asBool(pick(obj, 'secretScanEnabled', 'secret_scan_enabled', 'secretScanning', 'secret_scanning'));
        const br = asBool(pick(obj, 'branchProtected', 'branch_protected', 'branchProtection', 'branch_protection'));
        if (sec === undefined && br === undefined) return null;
        compliant = (sec ?? true) && (br ?? true);
        break;
      }
    }
  }

  return { source, entityHash, observedAtMs, compliant };
}

/**
 * 슬라이딩 윈도우 기반 인메모리 이벤트 요약 저장소.
 * 원문 로그는 저장하지 않고 `(source, entityHash)`별 최신 준수 상태만 유지한다.
 */
export class EventSummaryStore {
  private readonly buckets = new Map<ReceiverEventSource, Map<string, NormalizedEventRecord>>();
  private readonly windowMs: number;
  private readonly nowFn: () => number;

  constructor(opts?: { windowHours?: number; now?: () => number }) {
    this.windowMs = Math.max(1, opts?.windowHours ?? 24) * 60 * 60 * 1000;
    this.nowFn = opts?.now ?? (() => Date.now());
  }

  ingest(payload: unknown): { accepted: number; ignored: number } {
    const items = Array.isArray(payload) ? payload : [payload];
    const now = this.nowFn();
    let accepted = 0;
    let ignored = 0;

    for (const item of items) {
      const rec = normalizeSecurityEvent(item, now);
      if (!rec) {
        ignored += 1;
        continue;
      }
      let bucket = this.buckets.get(rec.source);
      if (!bucket) {
        bucket = new Map();
        this.buckets.set(rec.source, bucket);
      }
      const prev = bucket.get(rec.entityHash);
      if (!prev || rec.observedAtMs >= prev.observedAtMs) {
        if (!prev && bucket.size >= MAX_ENTITIES_PER_SOURCE) {
          this.pruneSource(rec.source, now);
          if (bucket.size >= MAX_ENTITIES_PER_SOURCE) {
            ignored += 1;
            continue;
          }
        }
        bucket.set(rec.entityHash, rec);
      }
      accepted += 1;
    }

    return { accepted, ignored };
  }

  private pruneSource(source: ReceiverEventSource, now: number): void {
    const bucket = this.buckets.get(source);
    if (!bucket) return;
    const cutoff = now - this.windowMs;
    for (const [k, v] of bucket.entries()) {
      if (v.observedAtMs < cutoff) bucket.delete(k);
    }
  }

  summarize(source: ReceiverEventSource): SourceSummary | null {
    const now = this.nowFn();
    this.pruneSource(source, now);
    const bucket = this.buckets.get(source);
    if (!bucket || bucket.size === 0) return null;

    let compliantCount = 0;
    let nonCompliantCount = 0;
    let latestMs = 0;
    for (const rec of bucket.values()) {
      if (rec.compliant) compliantCount += 1;
      else nonCompliantCount += 1;
      if (rec.observedAtMs > latestMs) latestMs = rec.observedAtMs;
    }

    return {
      source,
      entityCount: bucket.size,
      compliantCount,
      nonCompliantCount,
      latestEventAt: new Date(latestMs).toISOString(),
      allCompliant: nonCompliantCount === 0,
    };
  }

  stats(): Record<string, SourceSummary> {
    const out: Record<string, SourceSummary> = {};
    for (const src of VALID_SOURCES) {
      const s = this.summarize(src);
      if (s) out[src] = s;
    }
    return out;
  }
}

const SOURCE_TO_FACT: Record<ReceiverEventSource, { factKey: string; collectorName: string }> = {
  edr: { factKey: 'tech.antimalware_auto_update', collectorName: 'receiver_edr_summary' },
  mdm: { factKey: 'tech.endpoint_encryption_and_mdm_enforced', collectorName: 'receiver_mdm_summary' },
  vpn: { factKey: 'tech.remote_access_vpn_mfa_enforced', collectorName: 'receiver_vpn_summary' },
  patch: { factKey: 'tech.security_patch_management_enforced', collectorName: 'receiver_patch_summary' },
  scm: { factKey: 'dev.source_code_access_and_secrets_protected', collectorName: 'receiver_scm_summary' },
};

/**
 * EventSummaryStore의 소스별 요약 결과를 AuditPulse Collector 배열로 변환한다.
 * 최근 윈도우 내 수신 이벤트가 없는 소스는 CollectorSkip으로 건너뛰어 서버가 UNKNOWN을 유지한다.
 */
export function createLogReceiverCollectors(store: EventSummaryStore, receiverLabel = 'webhook-receiver'): Collector[] {
  return (Object.keys(SOURCE_TO_FACT) as ReceiverEventSource[]).map((source) => {
    const { factKey, collectorName } = SOURCE_TO_FACT[source];
    return {
      name: collectorName,
      run: async (): Promise<AgentObservationInput[]> => {
        const summary = store.summarize(source);
        if (!summary) {
          throw new CollectorSkip('NO_RECENT_EVENTS', `${source} 수신 이벤트 없음`);
        }
        return [
          {
            factKey,
            collectorName,
            targetResource: `receiver://${receiverLabel}/${source}`,
            value: summary.allCompliant,
            valueKind: 'bool',
            rawSnapshotForHash: summary,
          },
        ];
      },
    };
  });
}

export interface ReceiverHttpResponse {
  status: number;
  body: Record<string, unknown>;
}

/**
 * HTTP 요청 처리기(단위 테스트 가능하도록 순수 요청/응답 객체로 분리).
 */
export function handleReceiverRequest(
  store: EventSummaryStore,
  req: { method?: string; url?: string; authHeader?: string; rawBody?: string },
  opts?: { authToken?: string },
): ReceiverHttpResponse {
  const pathOnly = (req.url ?? '/').split('?')[0];
  const method = (req.method ?? 'GET').toUpperCase();

  if (method === 'GET' && pathOnly === '/health') {
    return { status: 200, body: { status: 'ok', sources: store.stats() } };
  }

  if (method === 'POST' && pathOnly === '/events') {
    const expectedToken = opts?.authToken?.trim();
    if (expectedToken) {
      const provided = (req.authHeader ?? '').replace(/^Bearer\s+/i, '').trim();
      if (provided !== expectedToken) {
        return { status: 401, body: { error: 'UNAUTHORIZED' } };
      }
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(req.rawBody ?? '');
    } catch {
      return { status: 400, body: { error: 'INVALID_JSON' } };
    }

    const result = store.ingest(parsed);
    return { status: 202, body: { status: 'accepted', ...result } };
  }

  return { status: 404, body: { error: 'NOT_FOUND' } };
}

/**
 * 초경량 HTTP Webhook/로그 수신 서버 (EDR/MDM/VPN/CI 등이 POST /events 로 푸시).
 */
export function startLogReceiverServer(
  store: EventSummaryStore,
  opts?: { host?: string; port?: number; authToken?: string },
): Promise<{ server: http.Server; host: string; port: number }> {
  const host = opts?.host ?? process.env.AGENT_RECEIVER_HOST?.trim() ?? '127.0.0.1';
  const port = opts?.port ?? Number(process.env.AGENT_RECEIVER_PORT ?? 5055);
  const authToken = opts?.authToken ?? process.env.AGENT_RECEIVER_TOKEN?.trim();

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let tooLarge = false;

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (tooLarge) {
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'PAYLOAD_TOO_LARGE' }));
        return;
      }
      const rawBody = Buffer.concat(chunks).toString('utf-8');
      const result = handleReceiverRequest(
        store,
        {
          method: req.method,
          url: req.url,
          authHeader: req.headers.authorization,
          rawBody,
        },
        { authToken },
      );
      res.writeHead(result.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result.body));
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      resolve({ server, host, port: boundPort });
    });
  });
}
