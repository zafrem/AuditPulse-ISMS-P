import { FACT_SCHEMA } from './schema.js';
import type { ConditionClause, ConditionGroup, EvaluationRule, RuleOperator } from '../types.js';

const OPERATORS: readonly RuleOperator[] = [
  '==', '!=', '>=', '<=', '>', '<', 'in', 'contains_all', 'contains_any', 'date_within_days',
];
const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
const DOMAINS = ['1. 관리체계 수립 및 운영', '2. 보호대책 요구사항', '3. 개인정보 처리단계별 요구사항'];
const STATUSES = ['ACTIVE', 'DRAFT', 'ARCHIVED'];

const FIELDS = new Map(FACT_SCHEMA.map((f) => [f.key, f]));

function validateClause(clause: ConditionClause, where: string, errors: string[]): void {
  const field = FIELDS.get(clause.fact);
  if (!field) {
    errors.push(`${where}: 스키마에 없는 팩트 ${clause.fact}`);
    return;
  }
  if (!OPERATORS.includes(clause.op)) {
    errors.push(`${where}: 허용되지 않은 연산자 ${clause.op}`);
    return;
  }
  const v = clause.value;
  switch (clause.op) {
    case '>=':
    case '<=':
    case '>':
    case '<':
      if (typeof v !== 'number' || !Number.isFinite(v)) errors.push(`${where}: ${clause.op} 는 숫자 값이 필요합니다.`);
      else if (field.type !== 'integer' && field.type !== 'number') errors.push(`${where}: ${clause.fact} 는 숫자 필드가 아닙니다.`);
      break;
    case 'in':
    case 'contains_all':
    case 'contains_any': {
      if (!Array.isArray(v) || v.length === 0) {
        errors.push(`${where}: ${clause.op} 는 비어 있지 않은 배열이 필요합니다.`);
        break;
      }
      const allowed = (field.options ?? []).map((o) => o.value);
      if (allowed.length > 0 && v.some((x) => !allowed.includes(String(x)))) {
        errors.push(`${where}: ${clause.fact} 의 허용 선택지(${allowed.join(', ')}) 밖의 값이 있습니다.`);
      }
      break;
    }
    case 'date_within_days':
      if (typeof v !== 'number' || v < 0) errors.push(`${where}: date_within_days 는 0 이상의 숫자가 필요합니다.`);
      else if (field.type !== 'date') errors.push(`${where}: ${clause.fact} 는 날짜 필드가 아닙니다.`);
      break;
    case '==':
    case '!=':
      if (field.type === 'boolean' && typeof v !== 'boolean') errors.push(`${where}: ${clause.fact} 는 true/false 와 비교해야 합니다.`);
      if ((field.type === 'integer' || field.type === 'number') && typeof v !== 'number') errors.push(`${where}: ${clause.fact} 는 숫자와 비교해야 합니다.`);
      if (field.type === 'enum' && !(field.options ?? []).some((o) => o.value === v)) errors.push(`${where}: ${clause.fact} 의 허용 선택지가 아닙니다.`);
      break;
  }
}

function validateGroup(group: ConditionGroup | undefined, where: string, errors: string[], required: boolean): void {
  if (!group) {
    if (required) errors.push(`${where}: 조건 그룹이 없습니다.`);
    return;
  }
  const clauses = [...(group.all ?? []), ...(group.any ?? [])];
  if (clauses.length === 0 && required) errors.push(`${where}: 최소 한 개의 조건이 필요합니다.`);
  for (const c of group.all ?? []) validateClause(c, `${where}.all`, errors);
  for (const c of group.any ?? []) validateClause(c, `${where}.any`, errors);
}

/** 규칙 스키마 유효성 검증 (FR-LAW-007: 규칙 수동 편집·AI 초안 반영 전 검증). 오류 메시지 배열을 반환한다. */
export function validateRule(rule: EvaluationRule): string[] {
  const errors: string[] = [];
  if (!/^RULE-[A-Z]+-\d+[A-Z]?$/.test(rule.ruleId)) errors.push('ruleId 형식 오류 (예: RULE-TECH-010)');
  if (!rule.version) errors.push('version 필수');
  if (!STATUSES.includes(rule.status)) errors.push(`status 오류: ${rule.status}`);
  if (!DOMAINS.includes(rule.domain)) errors.push(`domain 오류: ${rule.domain}`);
  if (!SEVERITIES.includes(rule.severity)) errors.push(`severity 오류: ${rule.severity}`);
  if (!rule.title?.trim()) errors.push('title 필수');
  if (!rule.remediation?.title || !rule.remediation?.action) errors.push('remediation(title, action) 필수');
  validateGroup(rule.evaluation, 'evaluation', errors, true);
  validateGroup(rule.applicability, 'applicability', errors, false);
  if (rule.evidenceRequirement) {
    const e = rule.evidenceRequirement;
    if (!FIELDS.has(e.factKey)) errors.push(`evidenceRequirement: 스키마에 없는 팩트 ${e.factKey}`);
    if (!(e.maxAgeDays > 0)) errors.push('evidenceRequirement.maxAgeDays 는 양수여야 합니다.');
    if (e.warnBeforeDays < 0 || e.warnBeforeDays >= e.maxAgeDays) errors.push('evidenceRequirement.warnBeforeDays 범위 오류');
  }
  return errors;
}
