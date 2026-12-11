import fs from 'node:fs';
import path from 'node:path';
import type { AuditPulseStore } from '../db.js';
import type { EvaluationRun, EvaluationRule } from '../types.js';
import { impactedRulesFor } from './lawDiff.js';
import { askClaudeJson, getRuntimeLlmSettings } from './llm.js';
import { TEMPLATES_DIR } from '../paths.js';
import { provenanceLines, type Provenance } from './provenance.js';

/**
 * 법령 점검 템플릿: 회사와 무관한 공통 산출물.
 * 법령 버전별로 한 번 만들고(Claude는 공개 법령 조문과 규칙 정의만 받는다), 사람이 승인한 뒤 모든 회사가 공유한다.
 * 회사별로는 템플릿의 체크포인트에 규칙 엔진 판정을 채운다(토큰 불필요).
 */
export interface TemplateCheckpoint {
  id: string;
  text: string;
  priority: 'HIGH' | 'MEDIUM' | 'LOW';
  /** 이 체크포인트를 자동 판정하는 규칙 (없으면 수동 확인 항목) */
  ruleIds: string[];
  factKeys: string[];
  /** 수동 확인 시 준비할 증적 안내 */
  evidenceHint: string;
}

export interface TemplateArticle {
  articleNo: string;
  title: string;
  /** 조문 원문 해시: 같으면 재생성하지 않는다 */
  articleHash: string;
  requirementSummary: string;
  checkpoints: TemplateCheckpoint[];
}

export interface LawTemplate {
  lawId: string;
  lawName: string;
  versionKey: string;
  effectiveDate: string;
  docHash: string;
  generatedAt: string;
  model: string;
  status: 'DRAFT' | 'APPROVED';
  approvedBy?: string;
  approvedAt?: string;
  articles: TemplateArticle[];
}

type Kind = 'draft' | 'approved';
const file = (dir: string, lawId: string, kind: Kind) => path.join(dir, `${lawId}.${kind}.json`);

export function readTemplate(lawId: string, kind: Kind, dir = TEMPLATES_DIR): LawTemplate | null {
  try {
    return JSON.parse(fs.readFileSync(file(dir, lawId, kind), 'utf-8')) as LawTemplate;
  } catch {
    return null;
  }
}

function writeTemplate(t: LawTemplate, kind: Kind, dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file(dir, t.lawId, kind), `${JSON.stringify(t, null, 2)}\n`, 'utf-8');
}

export function listTemplates(dir = TEMPLATES_DIR): Array<{ lawId: string; draft: LawTemplate | null; approved: LawTemplate | null }> {
  if (!fs.existsSync(dir)) return [];
  const ids = new Set(fs.readdirSync(dir).map((f) => /^(.+)\.(draft|approved)\.json$/.exec(f)?.[1]).filter((x): x is string => !!x));
  return Array.from(ids).sort().map((lawId) => ({ lawId, draft: readTemplate(lawId, 'draft', dir), approved: readTemplate(lawId, 'approved', dir) }));
}

export function approveTemplate(lawId: string, actor: string, dir = TEMPLATES_DIR, now = new Date()): LawTemplate | null {
  const draft = readTemplate(lawId, 'draft', dir);
  if (!draft) return null;
  const approved: LawTemplate = { ...draft, status: 'APPROVED', approvedBy: actor, approvedAt: now.toISOString() };
  writeTemplate(approved, 'approved', dir);
  writeTemplate(approved, 'draft', dir);
  return approved;
}

// ---------------------------------------------------------------------------
// 생성 (Claude, 회사 데이터 미전송)
// ---------------------------------------------------------------------------

const SYSTEM_PROMPT =
  '당신은 한국 개인정보보호법령과 ISMS-P 심사에 정통한 컴플라이언스 분석가입니다. ' +
  '공개 법령 조문과 그 조문에 연결된 자동 점검 규칙을 받아, 어떤 회사에나 적용할 수 있는 점검 템플릿을 만드십시오. ' +
  '다음 JSON 객체 하나만 출력하십시오(설명·코드블록 금지):\n' +
  '{"articles":[{"articleNo":"제6조","requirementSummary":"요구사항 요약(2문장 이내)",' +
  '"checkpoints":[{"text":"담당자가 확인할 구체 점검 항목","priority":"HIGH|MEDIUM|LOW",' +
  '"ruleIds":["이 항목을 자동 판정하는 규칙 id(없으면 빈 배열)"],"factKeys":["관련 팩트 key(없으면 빈 배열)"],' +
  '"evidenceHint":"수동 확인 시 준비할 증적(예: 정책 문서, 점검 이력)"}]}]}\n' +
  '규칙: (1) 조문 원문에 있는 요구사항만 근거로 할 것. 지어내지 말 것. (2) ruleIds와 factKeys는 입력에 있는 값만 사용할 것. ' +
  '(3) 설정값으로 자동 판정할 수 없는 정책·교육·문서·절차 요건도 수동 확인 체크포인트로 포함할 것. (4) 조문당 체크포인트는 최대 8개. ' +
  '(5) 특정 회사를 가정하지 말 것.';

const PRIORITIES = ['HIGH', 'MEDIUM', 'LOW'] as const;
const CHUNK = 5;

const factsOf = (r: EvaluationRule): string[] =>
  Array.from(new Set([...(r.evaluation.all ?? []), ...(r.evaluation.any ?? [])].map((c) => c.fact)));
const strs = (v: unknown, max: number, len: number): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, max).map((x) => x.slice(0, len)) : [];

export interface TemplateGenerationResult {
  template: LawTemplate | null;
  modelCalls: number;
  reusedArticles: number;
  generatedArticles: number;
  errors: string[];
}

export async function generateLawTemplate(
  store: AuditPulseStore,
  lawId: string,
  opts: { dir?: string; fetchImpl?: typeof fetch; now?: Date } = {},
): Promise<TemplateGenerationResult> {
  const dir = opts.dir ?? TEMPLATES_DIR;
  const now = opts.now ?? new Date();
  const snapshot = store.getLatestLawSnapshot(lawId);
  if (!snapshot) return { template: null, modelCalls: 0, reusedArticles: 0, generatedArticles: 0, errors: [`${lawId}: 법령 스냅샷이 없습니다. 먼저 법령 동기화를 실행하세요.`] };

  const rules = store.getAllRules().filter((r) => r.status !== 'ARCHIVED');
  const previous = readTemplate(lawId, 'draft', dir) ?? readTemplate(lawId, 'approved', dir);
  const prevByNo = new Map((previous?.articles ?? []).map((a) => [a.articleNo, a]));

  const kept = new Map<string, TemplateArticle>();
  const todo = [];
  for (const a of snapshot.articles) {
    const prev = prevByNo.get(a.articleNo);
    if (prev && prev.articleHash === a.hash) kept.set(a.articleNo, prev);
    else todo.push(a);
  }

  const errors: string[] = [];
  let calls = 0;
  let generated = 0;
  for (let i = 0; i < todo.length; i += CHUNK) {
    const chunk = todo.slice(i, i + CHUNK);
    const payload = chunk.map((a) => {
      const linked = impactedRulesFor(lawId, a.articleNo, a.linkedRuleIds, rules).map((x) => rules.find((r) => r.ruleId === x.ruleId)!);
      return {
        article: a,
        linked,
        body: {
          articleNo: a.articleNo,
          title: a.title,
          text: a.text.slice(0, 4000),
          linkedRules: linked.map((r) => ({ ruleId: r.ruleId, title: r.title, factKeys: factsOf(r), evaluation: r.evaluation })),
        },
      };
    });
    calls += 1;
    const out = await askClaudeJson(SYSTEM_PROMPT, JSON.stringify({ law: snapshot.lawName, version: snapshot.currentVersion, articles: payload.map((p) => p.body) }), {
      fetchImpl: opts.fetchImpl,
      maxTokens: 12000,
    });
    const list = Array.isArray(out?.articles) ? (out!.articles as Array<Record<string, unknown>>) : null;
    if (!list) {
      errors.push(`${lawId}: ${chunk.map((c) => c.articleNo).join(', ')} 생성 실패(키·설정·거절·형식 오류).`);
      continue;
    }
    for (const p of payload) {
      const r = list.find((x) => x.articleNo === p.article.articleNo);
      if (!r) {
        errors.push(`${lawId} ${p.article.articleNo}: 응답에 없음`);
        continue;
      }
      const ruleIdsAllowed = new Set(p.linked.map((x) => x.ruleId));
      const factsAllowed = new Set(p.linked.flatMap(factsOf));
      const cps = (Array.isArray(r.checkpoints) ? (r.checkpoints as Array<Record<string, unknown>>) : [])
        .filter((c) => typeof c?.text === 'string' && (c.text as string).trim())
        .slice(0, 8)
        .map((c, idx): TemplateCheckpoint => ({
          id: `${lawId}:${p.article.articleNo}:${idx + 1}`,
          text: (c.text as string).trim().slice(0, 300),
          priority: PRIORITIES.includes(c.priority as (typeof PRIORITIES)[number]) ? (c.priority as TemplateCheckpoint['priority']) : 'MEDIUM',
          ruleIds: strs(c.ruleIds, 6, 40).filter((id) => ruleIdsAllowed.has(id)),
          factKeys: strs(c.factKeys, 10, 120).filter((k) => factsAllowed.has(k)),
          evidenceHint: typeof c.evidenceHint === 'string' ? c.evidenceHint.slice(0, 200) : '',
        }));
      kept.set(p.article.articleNo, {
        articleNo: p.article.articleNo,
        title: p.article.title,
        articleHash: p.article.hash,
        requirementSummary: typeof r.requirementSummary === 'string' ? r.requirementSummary.slice(0, 600) : '',
        checkpoints: cps,
      });
      generated += 1;
    }
  }

  const articles = snapshot.articles.map((a) => kept.get(a.articleNo)).filter((x): x is TemplateArticle => !!x);
  if (calls > 0 && generated === 0 && kept.size === 0) {
    return { template: null, modelCalls: calls, reusedArticles: 0, generatedArticles: 0, errors };
  }
  const template: LawTemplate = {
    lawId,
    lawName: snapshot.lawName,
    versionKey: snapshot.versionKey,
    effectiveDate: snapshot.effectiveDate,
    docHash: snapshot.docHash,
    generatedAt: now.toISOString(),
    model: getRuntimeLlmSettings().model,
    status: 'DRAFT',
    articles,
  };
  // 변경이 없고 이미 같은 내용이면 파일을 건드리지 않는다
  if (calls > 0 || !previous || previous.docHash !== template.docHash) writeTemplate(template, 'draft', dir);
  return { template, modelCalls: calls, reusedArticles: kept.size - generated, generatedArticles: generated, errors };
}

// ---------------------------------------------------------------------------
// 회사별 채움 (결정론, 토큰 불필요)
// ---------------------------------------------------------------------------

export type ChecklistStatus = 'MET' | 'NOT_MET' | 'EXPIRING' | 'UNKNOWN' | 'N/A' | 'MANUAL';

export interface ChecklistItem {
  id: string;
  text: string;
  priority: TemplateCheckpoint['priority'];
  status: ChecklistStatus;
  basis: string;
  observedFacts: Array<{ key: string; value: unknown; source: string }>;
  evidenceHint: string;
}

export interface ChecklistArticle {
  lawId: string;
  lawName: string;
  articleNo: string;
  title: string;
  requirementSummary: string;
  items: ChecklistItem[];
}

export interface CompanyChecklist {
  provenance?: Provenance;
  generatedAt: string;
  evaluationId: string;
  templateVersions: Array<{ lawId: string; versionKey: string; status: string }>;
  summary: Record<ChecklistStatus, number>;
  articles: ChecklistArticle[];
}

const RANK: Record<string, number> = { FAIL: 5, PARTIAL: 4, UNKNOWN: 3, WARN: 2, PASS: 1, 'N/A': 0 };
const MAP: Record<string, ChecklistStatus> = { FAIL: 'NOT_MET', PARTIAL: 'NOT_MET', UNKNOWN: 'UNKNOWN', WARN: 'EXPIRING', PASS: 'MET', 'N/A': 'N/A' };

export function fillTemplates(templates: LawTemplate[], run: EvaluationRun, now = new Date(), provenance?: Provenance): CompanyChecklist {
  const items = new Map(run.results.map((r) => [r.ruleId, r]));
  const summary: Record<ChecklistStatus, number> = { MET: 0, NOT_MET: 0, EXPIRING: 0, UNKNOWN: 0, 'N/A': 0, MANUAL: 0 };
  const articles: ChecklistArticle[] = [];

  for (const t of templates) {
    for (const a of t.articles) {
      const out: ChecklistItem[] = a.checkpoints.map((c) => {
        const res = c.ruleIds.map((id) => items.get(id)).filter((x): x is NonNullable<typeof x> => !!x);
        let status: ChecklistStatus = 'MANUAL';
        let basis = '자동 판정 규칙 없음: 증적을 직접 확인하세요.';
        if (res.length > 0) {
          const worst = res.reduce((x, y) => (RANK[y.status] > RANK[x.status] ? y : x));
          status = MAP[worst.status];
          basis = res.map((r) => `${r.ruleId}=${r.status}`).join(', ');
        }
        const observed = res.flatMap((r) =>
          Object.entries(r.observedFacts)
            .filter(([k]) => c.factKeys.length === 0 || c.factKeys.includes(k))
            .map(([key, v]) => ({ key, value: v.value, source: v.source })),
        );
        summary[status] += 1;
        return { id: c.id, text: c.text, priority: c.priority, status, basis, observedFacts: observed, evidenceHint: c.evidenceHint };
      });
      articles.push({ lawId: t.lawId, lawName: t.lawName, articleNo: a.articleNo, title: a.title, requirementSummary: a.requirementSummary, items: out });
    }
  }
  return {
    provenance,
    generatedAt: now.toISOString(),
    evaluationId: run.id,
    templateVersions: templates.map((t) => ({ lawId: t.lawId, versionKey: t.versionKey, status: t.status })),
    summary,
    articles,
  };
}

const LABEL: Record<ChecklistStatus, string> = { MET: '충족', NOT_MET: '미충족', EXPIRING: '만료 임박', UNKNOWN: '판정 불가', 'N/A': '해당 없음', MANUAL: '수동 확인' };

export function checklistToMarkdown(c: CompanyChecklist, company = ''): string {
  const out = [
    `# 법령 점검 체크리스트${company ? ` — ${company}` : ''}`,
    '',
    `- 생성: ${c.generatedAt} / 기준 평가 ${c.evaluationId}`,
    `- 요약: ${(Object.keys(LABEL) as ChecklistStatus[]).map((k) => `${LABEL[k]} ${c.summary[k]}`).join(', ')}`,
    '- 템플릿: ' + c.templateVersions.map((t) => `${t.lawId} ${t.versionKey} (${t.status})`).join(', '),
    '',
    ...(c.provenance ? ['> **출처 요약**', ...provenanceLines(c.provenance).map((l) => `> - ${l}`), ''] : []),
  ];
  for (const a of c.articles) {
    out.push(`## ${a.lawId} ${a.articleNo} ${a.title}`, '', a.requirementSummary, '');
    for (const i of a.items) {
      out.push(`- [${i.status === 'MET' ? 'x' : ' '}] **${LABEL[i.status]}** (${i.priority}) ${i.text}`);
      out.push(`  - 근거: ${i.basis}${i.status === 'MANUAL' && i.evidenceHint ? ` / 증적 안내: ${i.evidenceHint}` : ''}`);
    }
    out.push('');
  }
  return out.join('\n');
}
