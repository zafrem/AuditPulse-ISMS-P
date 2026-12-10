import type { EvaluationRule } from '../types.js';
import { articleNoFromReference, type LawArticle, type LawSnapshot } from './lawParser.js';

export type LawChangeType = 'ADDED' | 'MODIFIED' | 'REMOVED';

export interface ImpactedRule {
  ruleId: string;
  title: string;
  ismspControlCode: string;
  ismspControlName: string;
  /** 영향 판단 근거: 규칙의 법령 참조 또는 법령 문서의 연계 주석 */
  via: 'RULE_REFERENCE' | 'LAW_ANNOTATION';
}

export interface LawChange {
  lawId: string;
  lawName: string;
  articleNo: string;
  title: string;
  changeType: LawChangeType;
  before: string;
  after: string;
  hashBefore: string;
  hashAfter: string;
  impactedRules: ImpactedRule[];
}

export interface LawChangeSet {
  id: string;
  lawId: string;
  lawName: string;
  detectedAt: string;
  fromVersion: string;
  toVersion: string;
  changes: LawChange[];
}

/** 이전 스냅샷과 새 스냅샷을 조문 단위로 비교한다. */
export function diffSnapshots(prev: LawSnapshot, next: LawSnapshot, rules: EvaluationRule[]): LawChange[] {
  const before = new Map<string, LawArticle>(prev.articles.map((a) => [a.articleNo, a]));
  const after = new Map<string, LawArticle>(next.articles.map((a) => [a.articleNo, a]));
  const changes: LawChange[] = [];

  const make = (type: LawChangeType, b: LawArticle | undefined, a: LawArticle | undefined): LawChange => {
    const ref = (a ?? b)!;
    return {
      lawId: next.lawId,
      lawName: next.lawName,
      articleNo: ref.articleNo,
      title: ref.title,
      changeType: type,
      before: b?.text ?? '',
      after: a?.text ?? '',
      hashBefore: b?.hash ?? '',
      hashAfter: a?.hash ?? '',
      impactedRules: impactedRulesFor(next.lawId, ref.articleNo, [...(a?.linkedRuleIds ?? []), ...(b?.linkedRuleIds ?? [])], rules),
    };
  };

  for (const [no, a] of after) {
    const b = before.get(no);
    if (!b) changes.push(make('ADDED', undefined, a));
    else if (b.hash !== a.hash) changes.push(make('MODIFIED', b, a));
  }
  for (const [no, b] of before) {
    if (!after.has(no)) changes.push(make('REMOVED', b, undefined));
  }
  return changes.sort((x, y) => x.articleNo.localeCompare(y.articleNo, 'ko'));
}

/** 변경된 조문에 근거하는 규칙 목록 (규칙의 lawReferences + 법령 문서의 연계 주석) */
export function impactedRulesFor(
  lawId: string,
  articleNo: string,
  annotatedRuleIds: string[],
  rules: EvaluationRule[],
): ImpactedRule[] {
  const out = new Map<string, ImpactedRule>();
  for (const r of rules) {
    if (r.status === 'ARCHIVED') continue;
    const byRef = r.lawReferences.some((l) => l.lawId === lawId && articleNoFromReference(l.article) === articleNo);
    const byNote = annotatedRuleIds.includes(r.ruleId);
    if (byRef || byNote) {
      out.set(r.ruleId, {
        ruleId: r.ruleId,
        title: r.title,
        ismspControlCode: r.ismspControlCode,
        ismspControlName: r.ismspControlName,
        via: byRef ? 'RULE_REFERENCE' : 'LAW_ANNOTATION',
      });
    }
  }
  return Array.from(out.values());
}
