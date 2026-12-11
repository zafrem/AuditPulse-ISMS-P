import crypto from 'node:crypto';
import type { AuditPulseStore } from '../db.js';
import type { EvaluationRun, RuleEvaluationItem } from '../types.js';
import { impactedRulesFor } from './lawDiff.js';
import { askClaudeJson, getRuntimeLlmSettings } from './llm.js';
import { buildProvenance, provenanceLines, type Provenance } from './provenance.js';
import { FACT_SCHEMA } from './schema.js';

export type GapAssessment = 'CONSISTENT' | 'GAP' | 'UNCLEAR';

export interface ArticleAnalysis {
  lawId: string;
  articleNo: string;
  title: string;
  requirementSummary: string;
  assessment: GapAssessment;
  /** 판단에 사용한 팩트 키 (전송한 팩트 중에서만 허용) */
  evidenceFacts: string[];
  gaps: string[];
  checkpoints: Array<{ text: string; priority: 'HIGH' | 'MEDIUM' | 'LOW' }>;
  relatedRuleIds: string[];
  /** 결정론적 엔진의 해당 규칙 판정(기준 값). AI 의견과 다를 수 있다. */
  engineStatuses: Record<string, string>;
}

export interface LawGapReport {
  id: string;
  createdAt: string;
  evaluationId: string;
  model: string;
  lawsAnalyzed: string[];
  articles: ArticleAnalysis[];
  errors: string[];
  /** 이전 결과를 재사용한(토큰을 쓰지 않은) 조문 수 */
  cachedArticles?: number;
  provenance?: Provenance;
  notice: string;
}

const PROMPT_VERSION = 'gap-v1';

type Core = Pick<ArticleAnalysis, 'requirementSummary' | 'assessment' | 'evidenceFacts' | 'gaps' | 'checkpoints'>;

const NOTICE =
  'AI(Claude)가 법령 조문과 회사 설정 현황을 대조해 작성한 참고용 분석입니다. 최종 판정은 결정론적 규칙 엔진 결과이며, 법률 자문이나 공식 인증심사를 대체하지 않습니다. 전문가 검토 후 사용하십시오.';

const SYSTEM_PROMPT =
  '당신은 한국 개인정보보호법령과 ISMS-P 심사에 정통한 컴플라이언스 분석가입니다. ' +
  '입력으로 법령 조문 목록과, 각 조문에 연결된 점검 규칙의 현재 판정·관측된 설정값(익명 처리됨)을 받습니다. ' +
  '조문의 요구사항과 회사의 설정 현황을 비교해, 조문별로 다음 JSON 객체 하나만 출력하십시오(설명·코드블록 금지):\n' +
  '{"articles":[{"articleNo":"제6조","requirementSummary":"요구사항 요약(2문장 이내)",' +
  '"assessment":"CONSISTENT|GAP|UNCLEAR","evidenceFacts":["사용한 팩트 key"],' +
  '"gaps":["현황과 요구사항의 차이"],"checkpoints":[{"text":"담당자가 확인할 구체 항목","priority":"HIGH|MEDIUM|LOW"}]}]}\n' +
  '규칙: (1) 제공된 팩트·판정에 없는 사실을 추정하거나 지어내지 말 것. 정보가 없으면 assessment를 UNCLEAR로 하고 확인이 필요한 체크포인트를 낼 것. ' +
  '(2) evidenceFacts에는 입력에 있는 key만 쓸 것. (3) 체크포인트는 실행 가능한 문장으로, 조문당 최대 6개. ' +
  '(4) 설정값으로 확인할 수 없는 정책·교육·문서 요건은 증적 확인용 체크포인트로 제시할 것.';

interface SendableRule {
  ruleId: string;
  title: string;
  engineStatus: string;
  engineReason: string;
  facts: Array<{ key: string; label: string; value: unknown; source: string }>;
  dataQuality: string[];
}

const FACT_LABELS = new Map(FACT_SCHEMA.map((f) => [f.key, f.label]));

/** 전송용 규칙 요약: 설정값은 스키마에 정의된 팩트만, 문자열은 짧게 자른다. 회사명·증적 파일은 포함하지 않는다. */
export function toSendableRule(item: RuleEvaluationItem): SendableRule {
  const facts = Object.entries(item.observedFacts)
    .filter(([key]) => FACT_LABELS.has(key))
    .map(([key, v]) => ({
      key,
      label: FACT_LABELS.get(key)!,
      value: typeof v.value === 'string' ? v.value.slice(0, 100) : v.value,
      source: v.source,
    }));
  return {
    ruleId: item.ruleId,
    title: item.title,
    engineStatus: item.status,
    engineReason: item.reason.slice(0, 300),
    facts,
    dataQuality: (item.dataQuality ?? []).map((q) => `${q.factKey}:${q.issue}`),
  };
}

const ASSESSMENTS: GapAssessment[] = ['CONSISTENT', 'GAP', 'UNCLEAR'];
const PRIORITIES = ['HIGH', 'MEDIUM', 'LOW'] as const;
const strList = (v: unknown, max: number, len: number): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, max).map((x) => x.trim().slice(0, len)) : [];

export async function runLawGapAnalysis(
  store: AuditPulseStore,
  run: EvaluationRun,
  opts: { lawIds?: string[]; fetchImpl?: typeof fetch; now?: Date } = {},
): Promise<LawGapReport> {
  const now = opts.now ?? new Date();
  const rules = store.getAllRules();
  const items = new Map(run.results.map((r) => [r.ruleId, r]));
  const articles: ArticleAnalysis[] = [];
  const errors: string[] = [];
  const analyzed: string[] = [];
  let cachedCount = 0;

  for (const baseline of store.getLawBaselines()) {
    if (opts.lawIds && !opts.lawIds.includes(baseline.lawId)) continue;
    const snapshot = store.getLatestLawSnapshot(baseline.lawId);
    if (!snapshot) continue;

    // 연결된 규칙이 있는 조문만 분석 대상
    const targets = snapshot.articles
      .map((a) => ({ a, impacted: impactedRulesFor(snapshot.lawId, a.articleNo, a.linkedRuleIds, rules) }))
      .filter((t) => t.impacted.length > 0);
    if (targets.length === 0) continue;

    const payload = targets.map(({ a, impacted }) => ({
      articleNo: a.articleNo,
      title: a.title,
      text: a.text.slice(0, 3000),
      linkedRules: impacted.map((r) => items.get(r.ruleId)).filter((x): x is RuleEvaluationItem => !!x).map(toSendableRule),
    }));
    const allowedFacts = new Set(payload.flatMap((p) => p.linkedRules.flatMap((r) => r.facts.map((f) => f.key))));

    // 조문 원문·연결 규칙의 판정/관측값·모델 설정이 같으면 이전 분석 결과를 재사용한다 (토큰 0)
    const settings = getRuntimeLlmSettings();
    const keyOf = (p: (typeof payload)[number]) =>
      `gap:${crypto.createHash('sha256').update(JSON.stringify({ v: PROMPT_VERSION, m: settings.model, e: settings.effort, law: snapshot.lawId, p })).digest('hex')}`;
    const cached = new Map<string, Core>();
    const pending = payload.filter((p) => {
      const hit = store.getLlmCache<Core>(keyOf(p));
      if (hit) cached.set(p.articleNo, hit);
      return !hit;
    });

    let list: Array<Record<string, unknown>> = [];
    if (pending.length > 0) {
      const out = await askClaudeJson(
        SYSTEM_PROMPT,
        JSON.stringify({ law: snapshot.lawName, version: snapshot.currentVersion, effectiveDate: snapshot.effectiveDate, articles: pending }),
        { fetchImpl: opts.fetchImpl, maxTokens: 12000 },
      );
      if (!Array.isArray(out?.articles)) {
        errors.push(`${snapshot.lawId}: Claude 분석 결과를 받지 못했습니다(키·설정·거절·형식 오류).`);
        if (cached.size === 0) continue;
      } else {
        list = out!.articles as Array<Record<string, unknown>>;
      }
    }
    analyzed.push(snapshot.lawId);

    for (const t of targets) {
      let core = cached.get(t.a.articleNo);
      if (core) cachedCount += 1;
      else {
        const r = list.find((x) => x.articleNo === t.a.articleNo);
        if (!r) continue;
        core = {
          requirementSummary: typeof r.requirementSummary === 'string' ? r.requirementSummary.slice(0, 600) : '',
          assessment: ASSESSMENTS.includes(r.assessment as GapAssessment) ? (r.assessment as GapAssessment) : 'UNCLEAR',
          evidenceFacts: strList(r.evidenceFacts, 12, 120).filter((k) => allowedFacts.has(k)),
          gaps: strList(r.gaps, 8, 400),
          checkpoints: (Array.isArray(r.checkpoints) ? (r.checkpoints as Array<Record<string, unknown>>) : [])
            .filter((c) => typeof c?.text === 'string' && (c.text as string).trim())
            .slice(0, 6)
            .map((c) => ({
              text: (c.text as string).trim().slice(0, 300),
              priority: PRIORITIES.includes(c.priority as (typeof PRIORITIES)[number]) ? (c.priority as 'HIGH' | 'MEDIUM' | 'LOW') : 'MEDIUM',
            })),
        };
        const entry = payload.find((p) => p.articleNo === t.a.articleNo);
        if (entry) store.setLlmCache(keyOf(entry), core);
      }
      const ruleIds = t.impacted.map((x) => x.ruleId);
      articles.push({
        lawId: snapshot.lawId,
        articleNo: t.a.articleNo,
        title: t.a.title,
        ...core,
        relatedRuleIds: ruleIds,
        engineStatuses: Object.fromEntries(ruleIds.map((id) => [id, items.get(id)?.status ?? 'N/A'])),
      });
    }
  }

  return {
    id: `gap-${now.getTime()}-${crypto.randomBytes(2).toString('hex')}`,
    createdAt: now.toISOString(),
    evaluationId: run.id,
    model: getRuntimeLlmSettings().model,
    lawsAnalyzed: analyzed,
    articles,
    errors,
    cachedArticles: cachedCount,
    provenance: buildProvenance(store, run, now),
    notice: NOTICE,
  };
}

export function lawGapReportToMarkdown(report: LawGapReport, companyLabel = ''): string {
  const out = [
    `# 법령·현황 대조 분석 리포트${companyLabel ? ` — ${companyLabel}` : ''}`,
    '',
    `- 생성: ${report.createdAt} / 기준 평가 ${report.evaluationId} / 모델 ${report.model}`,
    `> ${report.notice}`,
    '',
    ...(report.provenance ? ['> **출처 요약**', ...provenanceLines(report.provenance).map((l) => `> - ${l}`), ''] : []),
  ];
  const mark: Record<GapAssessment, string> = { CONSISTENT: '부합', GAP: '차이 있음', UNCLEAR: '판단 불가' };
  for (const a of report.articles) {
    out.push(`## ${a.lawId} ${a.articleNo} ${a.title} — AI 의견: ${mark[a.assessment]}`, '');
    out.push(a.requirementSummary, '');
    out.push(`- 엔진 판정(기준): ${Object.entries(a.engineStatuses).map(([k, v]) => `${k}=${v}`).join(', ')}`);
    for (const g of a.gaps) out.push(`- 차이: ${g}`);
    if (a.checkpoints.length > 0) {
      out.push('', '체크포인트:');
      for (const c of a.checkpoints) out.push(`- [ ] (${c.priority}) ${c.text}`);
    }
    out.push('');
  }
  for (const e of report.errors) out.push(`> 경고: ${e}`);
  return out.join('\n');
}
