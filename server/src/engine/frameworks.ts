import fs from 'node:fs';
import path from 'node:path';
import { FRAMEWORKS_DIR } from '../paths.js';
import type { EvaluationRun, EvaluationStatus, RuleEvaluationItem } from '../types.js';
import { loadControlMaster, type ControlMaster } from './controls.js';
import { provenanceLines, type Provenance } from './provenance.js';

export interface FrameworkManifest {
  id: string;
  name: string;
  shortName: string;
  version: string;
  jurisdiction: string;
  category: 'certification' | 'regulation' | 'internal';
  isDefault?: boolean;
  description: string;
  controlsFile: string;
  crosswalkFile?: string;
  lawsDir?: string;
  docs?: Record<string, string>;
  domains: string[];
}

export interface LoadedFrameworkPack {
  manifest: FrameworkManifest;
  dir: string;
  controls: ControlMaster[];
  /** 통제코드 -> AuditPulse 규칙 ID 목록 (미지정 시 기본 isms-p 직접 매핑 사용) */
  crosswalk: Record<string, string[]> | null;
}

export type FrameworkControlStatus = EvaluationStatus | 'UNMAPPED';

export interface FrameworkControlResult {
  code: string;
  name: string;
  domain: string;
  status: FrameworkControlStatus;
  linkedRuleIds: string[];
  reasons: string[];
}

export interface FrameworkDomainSummary {
  domain: string;
  total: number;
  applicable: number;
  pass: number;
  warn: number;
  partial: number;
  fail: number;
  unknown: number;
  na: number;
  unmapped: number;
  complianceRate: number;
}

export interface FrameworkEvaluationView {
  framework: {
    id: string;
    name: string;
    shortName: string;
    version: string;
    jurisdiction: string;
    category: FrameworkManifest['category'];
    isDefault: boolean;
    description: string;
  };
  sourceEvaluationId: string;
  evaluatedAt: string;
  companyName: string;
  summary: {
    totalControls: number;
    mappedControls: number;
    applicableControls: number;
    passCount: number;
    warnCount: number;
    partialCount: number;
    failCount: number;
    unknownCount: number;
    naCount: number;
    unmappedCount: number;
    complianceRate: number;
  };
  domainSummaries: FrameworkDomainSummary[];
  controls: FrameworkControlResult[];
}

const WORST_PRIORITY: Record<EvaluationStatus, number> = {
  FAIL: 5,
  UNKNOWN: 4,
  PARTIAL: 3,
  WARN: 2,
  PASS: 1,
  'N/A': 0,
};

function loadPackFromDir(packDir: string): LoadedFrameworkPack | null {
  const manifestPath = path.join(packDir, 'framework.json');
  if (!fs.existsSync(manifestPath)) return null;
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as FrameworkManifest;
  const controlsPath = path.join(packDir, manifest.controlsFile || 'controls.csv');
  const controls = loadControlMaster(controlsPath) ?? [];

  let crosswalk: Record<string, string[]> | null = null;
  if (manifest.crosswalkFile) {
    const cwPath = path.join(packDir, manifest.crosswalkFile);
    if (fs.existsSync(cwPath)) {
      crosswalk = JSON.parse(fs.readFileSync(cwPath, 'utf-8')) as Record<string, string[]>;
    }
  }

  return { manifest, dir: packDir, controls, crosswalk };
}

/**
 * frameworks/* 아래의 모든 프레임워크 팩을 동적으로 로드한다.
 * 기본 팩(isDefault=true)을 맨 앞에 두고 나머지는 id 순으로 정렬한다.
 */
export function listFrameworkPacks(frameworksDir = FRAMEWORKS_DIR): LoadedFrameworkPack[] {
  if (!fs.existsSync(frameworksDir)) return [];
  const entries = fs.readdirSync(frameworksDir, { withFileTypes: true });
  const packs: LoadedFrameworkPack[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const loaded = loadPackFromDir(path.join(frameworksDir, entry.name));
    if (loaded) packs.push(loaded);
  }
  packs.sort((a, b) => {
    if (Boolean(a.manifest.isDefault) !== Boolean(b.manifest.isDefault)) {
      return a.manifest.isDefault ? -1 : 1;
    }
    return a.manifest.id.localeCompare(b.manifest.id);
  });
  return packs;
}

export function getFrameworkPack(id: string, frameworksDir = FRAMEWORKS_DIR): LoadedFrameworkPack | null {
  const packs = listFrameworkPacks(frameworksDir);
  return packs.find((p) => p.manifest.id === id) ?? null;
}

function rollupStatuses(items: RuleEvaluationItem[]): EvaluationStatus {
  const nonNa = items.filter((i) => i.status !== 'N/A');
  if (nonNa.length === 0) return 'N/A';
  let worst: EvaluationStatus = 'PASS';
  for (const item of nonNa) {
    if (WORST_PRIORITY[item.status] > WORST_PRIORITY[worst]) {
      worst = item.status;
    }
  }
  return worst;
}

/**
 * 단일 EvaluationRun(Collect Once)을 임의의 프레임워크 팩 기준(Comply Many)으로 투영 평가한다.
 */
export function evaluateFrameworkFromRun(
  pack: LoadedFrameworkPack,
  run: EvaluationRun,
): FrameworkEvaluationView {
  const byRuleId = new Map(run.results.map((r) => [r.ruleId, r]));
  const byControlCode = new Map<string, RuleEvaluationItem[]>();
  for (const r of run.results) {
    const list = byControlCode.get(r.ismspControlCode) ?? [];
    list.push(r);
    byControlCode.set(r.ismspControlCode, list);
  }

  const controlResults: FrameworkControlResult[] = pack.controls.map((ctrl) => {
    let linked: RuleEvaluationItem[] = [];
    if (pack.crosswalk) {
      const ruleIds = pack.crosswalk[ctrl.code] ?? [];
      linked = ruleIds
        .map((id) => byRuleId.get(id))
        .filter((x): x is RuleEvaluationItem => Boolean(x));
    } else {
      linked = byControlCode.get(ctrl.code) ?? [];
    }

    if (linked.length === 0) {
      return {
        code: ctrl.code,
        name: ctrl.name,
        domain: ctrl.domain,
        status: 'UNMAPPED',
        linkedRuleIds: [],
        reasons: ['연결된 자동·정형 평가 규칙이 없습니다(수동 확인 필요).'],
      };
    }

    return {
      code: ctrl.code,
      name: ctrl.name,
      domain: ctrl.domain,
      status: rollupStatuses(linked),
      linkedRuleIds: linked.map((r) => r.ruleId),
      reasons: linked.map((r) => `[${r.status}] ${r.ruleId}: ${r.reason}`),
    };
  });

  const domainOrder =
    pack.manifest.domains.length > 0
      ? pack.manifest.domains
      : Array.from(new Set(controlResults.map((c) => c.domain)));

  const domainSummaries: FrameworkDomainSummary[] = domainOrder.map((domain) => {
    const rows = controlResults.filter((c) => c.domain === domain);
    const pass = rows.filter((r) => r.status === 'PASS').length;
    const warn = rows.filter((r) => r.status === 'WARN').length;
    const partial = rows.filter((r) => r.status === 'PARTIAL').length;
    const fail = rows.filter((r) => r.status === 'FAIL').length;
    const unknown = rows.filter((r) => r.status === 'UNKNOWN').length;
    const na = rows.filter((r) => r.status === 'N/A').length;
    const unmapped = rows.filter((r) => r.status === 'UNMAPPED').length;
    const applicable = rows.length - na - unmapped;
    const score = pass + warn * 0.8 + partial * 0.5;
    const complianceRate = applicable > 0 ? Math.round((score / applicable) * 1000) / 10 : 0;
    return { domain, total: rows.length, applicable, pass, warn, partial, fail, unknown, na, unmapped, complianceRate };
  });

  const passCount = controlResults.filter((r) => r.status === 'PASS').length;
  const warnCount = controlResults.filter((r) => r.status === 'WARN').length;
  const partialCount = controlResults.filter((r) => r.status === 'PARTIAL').length;
  const failCount = controlResults.filter((r) => r.status === 'FAIL').length;
  const unknownCount = controlResults.filter((r) => r.status === 'UNKNOWN').length;
  const naCount = controlResults.filter((r) => r.status === 'N/A').length;
  const unmappedCount = controlResults.filter((r) => r.status === 'UNMAPPED').length;
  const mappedControls = controlResults.length - unmappedCount;
  const applicableControls = mappedControls - naCount;
  const totalScore = passCount + warnCount * 0.8 + partialCount * 0.5;
  const complianceRate =
    applicableControls > 0 ? Math.round((totalScore / applicableControls) * 1000) / 10 : 0;

  return {
    framework: {
      id: pack.manifest.id,
      name: pack.manifest.name,
      shortName: pack.manifest.shortName,
      version: pack.manifest.version,
      jurisdiction: pack.manifest.jurisdiction,
      category: pack.manifest.category,
      isDefault: Boolean(pack.manifest.isDefault),
      description: pack.manifest.description,
    },
    sourceEvaluationId: run.id,
    evaluatedAt: run.executedAt,
    companyName: run.companyName,
    summary: {
      totalControls: controlResults.length,
      mappedControls,
      applicableControls,
      passCount,
      warnCount,
      partialCount,
      failCount,
      unknownCount,
      naCount,
      unmappedCount,
      complianceRate,
    },
    domainSummaries,
    controls: controlResults,
  };
}

export function generateFrameworkMarkdownReport(
  view: FrameworkEvaluationView,
  provenance?: Provenance,
): string {
  const lines: string[] = [];
  lines.push(`# AuditPulse ${view.framework.name} 준수 현황 리포트`);
  lines.push('');
  lines.push(`- **대상 기업**: ${view.companyName}`);
  lines.push(`- **프레임워크**: ${view.framework.id} (${view.framework.version}, ${view.framework.jurisdiction})`);
  lines.push(`- **기준 평가 ID**: \`${view.sourceEvaluationId}\` (${view.evaluatedAt})`);
  lines.push('');
  if (provenance) {
    lines.push('> **출처 요약**');
    for (const l of provenanceLines(provenance)) lines.push(`> - ${l}`);
    lines.push('');
  }
  const s = view.summary;
  lines.push(`## 1. 종합 요약`);
  lines.push('');
  lines.push(`| 지표 | 결과 |`);
  lines.push(`| --- | --- |`);
  lines.push(`| 종합 준수율 | **${s.complianceRate}%** |`);
  lines.push(`| 매핑 / 전체 통제 | ${s.mappedControls} / ${s.totalControls} (적용 ${s.applicableControls} · N/A ${s.naCount} · 미매핑 ${s.unmappedCount}) |`);
  lines.push(`| 충족(PASS) / 임박(WARN) / 부분(PARTIAL) | ${s.passCount} / ${s.warnCount} / ${s.partialCount} |`);
  lines.push(`| 미충족(FAIL) / 판정불가(UNKNOWN) | ${s.failCount} / ${s.unknownCount} |`);
  lines.push('');
  lines.push(`## 2. 영역별 현황`);
  lines.push('');
  lines.push(`| 영역 | 적용/전체 | 충족 | 임박 | 미충족 | 판정불가 | 준수율 |`);
  lines.push(`| --- | --- | ---: | ---: | ---: | ---: | ---: |`);
  for (const d of view.domainSummaries) {
    lines.push(`| ${d.domain} | ${d.applicable}/${d.total} | ${d.pass} | ${d.warn} | ${d.fail + d.partial} | ${d.unknown} | **${d.complianceRate}%** |`);
  }
  lines.push('');
  lines.push(`## 3. 통제항목별 상세 매핑 결과`);
  lines.push('');
  lines.push(`| 코드 | 통제항목 | 영역 | 상태 | 연계 규칙 |`);
  lines.push(`| --- | --- | --- | --- | --- |`);
  for (const c of view.controls) {
    lines.push(`| ${c.code} | ${c.name} | ${c.domain} | **${c.status}** | ${c.linkedRuleIds.join(', ') || '-'} |`);
  }
  lines.push('');
  lines.push(`> **면책 고지**: 본 리포트는 AuditPulse에서 수집·정규화된 공통 팩트를 ${view.framework.shortName} 통제 기준에 자동 매핑해 산출한 내부 자체 점검 참고 자료이며, 공인 인증심사를 대체하지 않습니다.`);
  return lines.join('\n');
}
