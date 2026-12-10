import crypto from 'node:crypto';
import type { AuditPulseStore } from '../db.js';
import type { EvaluationRule, LawBaseline, RuleDraftProposal } from '../types.js';
import { FACT_SCHEMA } from './schema.js';
import { diffSnapshots, type LawChange, type LawChangeSet } from './lawDiff.js';
import {
  buildSnapshot,
  parseLawMarkdown,
  parseOpenApiLawJson,
  type LawSnapshot,
} from './lawParser.js';
import { loadLocalMarkdownLaws, readLawMarkdownContent, syncLawsAndProposeDraft } from './lawSync.js';
import { validateRule } from './ruleValidation.js';

const sleepReal = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 지수 백오프 재시도 (FR 운영 제약: Open API 장애·호출 제한 대응). 마지막 실패는 그대로 던진다. */
export async function withBackoff<T>(
  fn: () => Promise<T>,
  opts: { attempts?: number; baseDelayMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const attempts = opts.attempts ?? 3;
  const base = opts.baseDelayMs ?? 500;
  const sleep = opts.sleep ?? sleepReal;
  let lastErr: unknown;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (i < attempts - 1) await sleep(base * 2 ** i);
    }
  }
  throw lastErr;
}

export interface LawPipelineOptions {
  actor?: string;
  simulate?: boolean;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: Date;
}

export interface LawPipelineResult {
  mode: 'OPEN_API' | 'LOCAL_MARKDOWN' | 'MOCK_SIMULATION';
  syncedAt: string;
  updatedBaselines: LawBaseline[];
  detectedChanges: number;
  changeSets: LawChangeSet[];
  generatedProposals: RuleDraftProposal[];
  generatedProposal?: RuleDraftProposal;
  failures: string[];
  message: string;
}

// ---------------------------------------------------------------------------
// 국가법령정보센터 Open API
// ---------------------------------------------------------------------------

interface ApiLawHit {
  법령일련번호?: string;
  법령명한글?: string;
  시행일자?: string;
  공포번호?: string;
}

const asArray = <T>(v: T | T[] | undefined | null): T[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

async function fetchJson(url: URL, fetchImpl: typeof fetch): Promise<unknown> {
  const res = await fetchImpl(url.toString(), { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Open API로 법령(target=law) 조문을 받아 스냅샷으로 만든다. 고시(행정규칙)는 대상이 아니다. */
export async function fetchOpenApiSnapshot(
  oc: string,
  baseline: LawBaseline,
  opts: { fetchImpl: typeof fetch; sleep?: (ms: number) => Promise<void>; capturedAt?: string },
): Promise<LawSnapshot> {
  return withBackoff(
    async () => {
      const search = new URL('https://www.law.go.kr/DRF/lawSearch.do');
      search.searchParams.set('OC', oc);
      search.searchParams.set('target', 'law');
      search.searchParams.set('type', 'JSON');
      search.searchParams.set('query', baseline.lawName);
      const found = (await fetchJson(search, opts.fetchImpl)) as { LawSearch?: { law?: ApiLawHit | ApiLawHit[] } };
      const hits = asArray(found.LawSearch?.law);
      const hit = hits.find((h) => h.법령명한글 === baseline.lawName) ?? hits[0];
      if (!hit?.법령일련번호) throw new Error('법령 검색 결과 없음');

      const service = new URL('https://www.law.go.kr/DRF/lawService.do');
      service.searchParams.set('OC', oc);
      service.searchParams.set('target', 'law');
      service.searchParams.set('MST', hit.법령일련번호);
      service.searchParams.set('type', 'JSON');
      const articles = parseOpenApiLawJson(await fetchJson(service, opts.fetchImpl));
      if (articles.length === 0) throw new Error('조문 파싱 결과 없음');

      const eff = hit.시행일자 && hit.시행일자.length === 8
        ? `${hit.시행일자.slice(0, 4)}-${hit.시행일자.slice(4, 6)}-${hit.시행일자.slice(6, 8)}`
        : baseline.effectiveDate;
      return buildSnapshot(
        {
          lawId: baseline.lawId,
          lawName: baseline.lawName,
          effectiveDate: eff,
          currentVersion: hit.공포번호 ? `공포 제${hit.공포번호}호 (${eff})` : baseline.currentVersion,
          sourceMode: 'OPEN_API',
        },
        articles,
        opts.capturedAt,
      );
    },
    { sleep: opts.sleep },
  );
}

// ---------------------------------------------------------------------------
// 규칙 초안 생성 (결정론적 기본 + 선택적 LLM 보조, 모든 초안은 HITL 승인 필요)
// ---------------------------------------------------------------------------

interface LlmSuggestion {
  summary: string;
  evaluation?: EvaluationRule['evaluation'];
}

/**
 * LLM에는 공개 법령 조문(변경 전/후)과 규칙 정의, 허용 팩트 키(스키마 메타데이터)만 전달한다.
 * 회사 현황·증적 값은 전혀 전송하지 않는다. 응답은 반드시 스키마 검증을 통과해야 반영된다.
 */
export async function suggestWithLlm(
  change: LawChange,
  rule: EvaluationRule,
  apiKey: string,
  fetchImpl: typeof fetch,
): Promise<LlmSuggestion | null> {
  const factCatalog = FACT_SCHEMA.map((f) => ({
    key: f.key,
    type: f.type,
    options: f.options?.map((o) => o.value),
    min: f.min,
    max: f.max,
  }));
  try {
    const res = await fetchImpl('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              '당신은 한국 개인정보보호법·ISMS-P 규칙 분석기입니다. 공개 법령 조문의 변경 전/후와 현재 평가 규칙(JSON)을 받아, ' +
              'JSON 객체 {"summary": "2문장 이내 변경 요약", "evaluation": 수정된 evaluation 또는 null} 만 출력하십시오. ' +
              'evaluation은 {"all":[{"fact","op","value"}],"any":[...]} 형식이며 fact는 제공된 팩트 목록의 key만 사용할 수 있습니다. ' +
              '조문 변경이 평가 조건에 영향을 주지 않거나 확신할 수 없으면 evaluation을 null로 하십시오.',
          },
          {
            role: 'user',
            content: JSON.stringify({
              law: change.lawName,
              article: change.articleNo,
              before: change.before,
              after: change.after,
              currentRule: { ruleId: rule.ruleId, title: rule.title, evaluation: rule.evaluation },
              allowedFacts: factCatalog,
            }),
          },
        ],
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const parsed = JSON.parse(data.choices?.[0]?.message?.content ?? '{}') as Partial<LlmSuggestion>;
    if (typeof parsed.summary !== 'string' || parsed.summary.trim().length === 0) return null;
    return { summary: parsed.summary.trim(), evaluation: parsed.evaluation ?? undefined };
  } catch {
    return null;
  }
}

function draftVersion(base: string): string {
  return `${base.replace(/-draft.*/, '')}-draft-${Date.now().toString().slice(-6)}${crypto.randomBytes(1).toString('hex')}`;
}

export async function buildDraftsForChange(
  change: LawChange,
  rules: EvaluationRule[],
  existing: RuleDraftProposal[],
  snapshot: LawSnapshot,
  opts: { llmKey?: string; fetchImpl: typeof fetch; now: Date },
): Promise<RuleDraftProposal[]> {
  if (change.changeType === 'REMOVED') return []; // 삭제 조문은 영향도 보고만 하고 자동 초안은 만들지 않는다.
  const drafts: RuleDraftProposal[] = [];

  for (const impacted of change.impactedRules) {
    const rule = rules.find((r) => r.ruleId === impacted.ruleId);
    if (!rule) continue;
    // 같은 규칙·같은 조문 변경(해시)에 대한 초안이 이미 있으면 중복 생성하지 않는다.
    const dup = existing.some(
      (p) =>
        p.proposedRule.ruleId === rule.ruleId &&
        p.sourceChange?.lawId === change.lawId &&
        p.sourceChange?.articleNo === change.articleNo &&
        p.sourceChange?.hashAfter === change.hashAfter,
    );
    if (dup) continue;

    let evaluation = rule.evaluation;
    let summary = `${change.lawName} ${change.articleNo}(${change.title}) ${change.changeType === 'ADDED' ? '신설' : '개정'}: 조문 원문이 변경되었습니다. 평가 조건에 미치는 영향을 검토한 뒤 규칙을 편집·승인하십시오.`;
    let generatedBy: RuleDraftProposal['generatedBy'] = 'RULE_DIFF_ENGINE';
    let needsManualEdit = true;

    if (opts.llmKey) {
      const s = await suggestWithLlm(change, rule, opts.llmKey, opts.fetchImpl);
      if (s) {
        summary = s.summary;
        generatedBy = 'OPENAI_LLM';
        if (s.evaluation) {
          const candidate: EvaluationRule = { ...rule, status: 'DRAFT', evaluation: s.evaluation };
          if (validateRule(candidate).length === 0) {
            evaluation = s.evaluation;
            needsManualEdit = false; // 스키마 검증을 통과한 제안만 반영 (그래도 승인은 사람이 한다)
          }
        }
      }
    }

    const proposedRule: EvaluationRule = {
      ...rule,
      version: draftVersion(rule.version),
      status: 'DRAFT',
      evaluation,
      lawReferences: rule.lawReferences.map((l) =>
        l.lawId === change.lawId
          ? { ...l, effectiveDate: snapshot.effectiveDate || l.effectiveDate }
          : l,
      ),
    };
    drafts.push({
      id: `draft-${opts.now.getTime()}-${crypto.randomBytes(2).toString('hex')}`,
      createdAt: opts.now.toISOString(),
      status: 'PENDING',
      lawName: change.lawName,
      changedArticle: `${change.articleNo} (${change.title})`,
      changeSummary: summary,
      diffBefore: change.before,
      diffAfter: change.after,
      generatedBy,
      proposedRule,
      sourceChange: {
        lawId: change.lawId,
        articleNo: change.articleNo,
        changeType: change.changeType,
        hashBefore: change.hashBefore,
        hashAfter: change.hashAfter,
      },
      needsManualEdit,
    });
  }
  return drafts;
}

// ---------------------------------------------------------------------------
// 동기화 파이프라인
// ---------------------------------------------------------------------------

/**
 * 법령 수집 → 조문 파싱 → 스냅샷 버전 관리 → 조항 단위 Diff → 영향 규칙 식별 → 규칙 초안(HITL) 생성
 * - Open API 키(LAW_API_OC)가 있으면 법령(PIPA·ICNA)은 API 조문을, 그 외·장애 시에는 로컬 Markdown을 사용한다.
 * - 서로 다른 출처(sourceMode)의 스냅샷끼리는 비교하지 않는다. (표현 차이로 인한 오탐 방지)
 */
export async function runLawSync(store: AuditPulseStore, opts: LawPipelineOptions = {}): Promise<LawPipelineResult> {
  const actor = opts.actor ?? 'LAW_SYNC';
  const now = opts.now ?? new Date();
  const fetchImpl = opts.fetchImpl ?? fetch;

  if (opts.simulate) {
    const sim = await syncLawsAndProposeDraft({
      existingBaselines: store.getLawBaselines(),
      activeRules: store.getAllRules(),
      simulateAmendment: true,
    });
    for (const law of sim.updatedBaselines) store.upsertLawBaseline(law);
    if (sim.generatedProposal) store.saveProposal(sim.generatedProposal);
    store.addAuditLog(actor, 'LAW_AMENDMENT_SIMULATED', sim.mode, sim.message);
    return {
      mode: sim.mode,
      syncedAt: sim.syncedAt,
      updatedBaselines: sim.updatedBaselines,
      detectedChanges: sim.detectedChanges,
      changeSets: [],
      generatedProposals: sim.generatedProposal ? [sim.generatedProposal] : [],
      generatedProposal: sim.generatedProposal,
      failures: [],
      message: sim.message,
    };
  }

  const oc = process.env.LAW_API_OC?.trim();
  const llmKey = process.env.OPENAI_API_KEY?.trim();
  const rules = store.getAllRules();
  const existingProposals = store.getProposals();
  const localBaselines = loadLocalMarkdownLaws();
  const failures: string[] = [];
  const changeSets: LawChangeSet[] = [];
  const generated: RuleDraftProposal[] = [];
  const updatedBaselines: LawBaseline[] = [];
  let usedApi = false;
  let baselineOnly = 0;

  for (const local of localBaselines) {
    let snapshot: LawSnapshot | null = null;

    if (oc && (local.lawId === 'LAW-PIPA' || local.lawId === 'LAW-ICNA')) {
      try {
        snapshot = await fetchOpenApiSnapshot(oc, local, { fetchImpl, sleep: opts.sleep, capturedAt: now.toISOString() });
        usedApi = true;
      } catch (err) {
        failures.push(`${local.lawId}: Open API 실패, 로컬 Markdown 사용 (${(err as Error).message})`);
      }
    }
    if (!snapshot) {
      const doc = readLawMarkdownContent(local.lawId);
      snapshot = doc ? parseLawMarkdown(doc.content, now.toISOString()) : null;
    }
    if (!snapshot) {
      failures.push(`${local.lawId}: 법령 원문을 읽지 못했습니다.`);
      updatedBaselines.push({ ...local });
      continue;
    }

    const prev = store.getLatestLawSnapshot(snapshot.lawId, snapshot.sourceMode);
    if (!prev) {
      store.saveLawSnapshot(snapshot);
      baselineOnly += 1;
    } else if (prev.docHash !== snapshot.docHash) {
      store.saveLawSnapshot(snapshot);
      const changes = diffSnapshots(prev, snapshot, rules);
      if (changes.length > 0) {
        const set: LawChangeSet = {
          id: `lawchg-${now.getTime()}-${snapshot.lawId}`,
          lawId: snapshot.lawId,
          lawName: snapshot.lawName,
          detectedAt: now.toISOString(),
          fromVersion: prev.versionKey,
          toVersion: snapshot.versionKey,
          changes,
        };
        store.saveLawChangeSet(set);
        changeSets.push(set);
        for (const change of changes) {
          const drafts = await buildDraftsForChange(change, rules, [...existingProposals, ...generated], snapshot, {
            llmKey,
            fetchImpl,
            now,
          });
          for (const d of drafts) {
            store.saveProposal(d);
            generated.push(d);
          }
        }
      }
    }

    updatedBaselines.push({
      ...local,
      effectiveDate: snapshot.effectiveDate || local.effectiveDate,
      currentVersion: snapshot.currentVersion || local.currentVersion,
      sourceMode: snapshot.sourceMode,
      keyArticlesCount: snapshot.articles.length || local.keyArticlesCount,
      lastSyncedAt: now.toISOString(),
    });
  }

  for (const law of updatedBaselines) store.upsertLawBaseline(law);

  const detectedChanges = changeSets.reduce((n, s) => n + s.changes.length, 0);
  const parts = [
    `법령 ${updatedBaselines.length}종 동기화 (${usedApi ? 'Open API + 로컬 Markdown' : '로컬 Markdown'})`,
    baselineOnly > 0 ? `최초 기준 스냅샷 ${baselineOnly}건 저장` : '',
    `조문 변경 ${detectedChanges}건 감지`,
    generated.length > 0 ? `규칙 초안 ${generated.length}건 생성(승인 대기)` : '',
    failures.length > 0 ? `경고 ${failures.length}건` : '',
  ].filter(Boolean);
  const message = `${parts.join(', ')}.`;

  store.addAuditLog(actor, 'LAW_SYNCED', usedApi ? 'OPEN_API' : 'LOCAL_MARKDOWN', message);
  for (const f of failures) store.addAuditLog(actor, 'LAW_SYNC_WARNING', 'law-sync', f);
  for (const d of generated) {
    store.addAuditLog(actor, 'RULE_DRAFT_GENERATED', d.proposedRule.ruleId, `${d.lawName} ${d.changedArticle} (${d.generatedBy})`);
  }

  return {
    mode: usedApi ? 'OPEN_API' : 'LOCAL_MARKDOWN',
    syncedAt: now.toISOString(),
    updatedBaselines,
    detectedChanges,
    changeSets,
    generatedProposals: generated,
    generatedProposal: generated[0],
    failures,
    message,
  };
}

/** 정기 자동 수집 (FR-LAW-001). 실패는 감사 로그로 남기고 다음 주기에 재시도한다. */
export function startLawSyncSchedule(
  store: AuditPulseStore,
  hours = Number(process.env.LAW_SYNC_INTERVAL_HOURS ?? 24),
): NodeJS.Timeout | null {
  if (!Number.isFinite(hours) || hours <= 0) return null;
  const run = () => {
    runLawSync(store, { actor: 'LAW_SCHEDULER' }).catch((err) => {
      store.addAuditLog('LAW_SCHEDULER', 'LAW_SYNC_FAILED', 'law-sync', String(err));
      console.error('[AuditPulse-ISMS-P] 법령 자동 수집 실패:', err);
    });
  };
  run(); // 기동 직후 1회: 최초 기준 스냅샷 확보
  const timer = setInterval(run, hours * 3600 * 1000);
  timer.unref?.();
  return timer;
}
