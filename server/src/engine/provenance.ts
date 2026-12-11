import type { AuditPulseStore } from '../db.js';
import type { EvaluationRun } from '../types.js';
import { canonicalJson, sha256Hex } from './hash.js';
import { listTemplates } from './lawTemplate.js';

/**
 * 출처 요약: 리포트의 값이 어떤 평가·입력·규칙·법령·템플릿 버전에서 나왔는지 한 곳에 모은다.
 * 평가 시점 정보(평가 ID, 입력 해시, 규칙셋·법령 기준 버전)와, 리포트 생성 시점의 법령 스냅샷·템플릿 정보를 구분해 담는다.
 */
export interface Provenance {
  generatedAt: string;
  evaluation: {
    id: string;
    executedAt: string;
    trigger: string;
    postureSnapshotId: string;
    /** 평가 입력(현황 팩트·증적 해시·규칙 버전)의 해시. 평가 시점에 기록됨(이전 버전에서 만든 평가는 없음) */
    inputHash: string | null;
    /** 저장된 평가 결과(요약+판정)의 해시. 리포트가 이 평가에서 나왔음을 확인하는 데 사용 */
    resultHash: string;
    rulesetVersion: string;
    lawBaselineVersion: string;
  };
  /** 리포트 생성 시점에 저장된 최신 법령 스냅샷 */
  laws: Array<{ lawId: string; versionKey: string; docHash: string }>;
  /** 리포트 생성 시점의 승인된 법령 점검 템플릿 */
  templates: Array<{ lawId: string; versionKey: string; approvedAt?: string }>;
}

export function buildProvenance(store: AuditPulseStore, run: EvaluationRun, now = new Date()): Provenance {
  const laws = store
    .getLawBaselines()
    .map((b) => store.getLatestLawSnapshot(b.lawId))
    .filter((s): s is NonNullable<typeof s> => !!s)
    .map((s) => ({ lawId: s.lawId, versionKey: s.versionKey, docHash: s.docHash.slice(0, 16) }));
  const templates = listTemplates()
    .filter((t) => t.approved)
    .map((t) => ({ lawId: t.lawId, versionKey: t.approved!.versionKey, approvedAt: t.approved!.approvedAt }));
  return {
    generatedAt: now.toISOString(),
    evaluation: {
      id: run.id,
      executedAt: run.executedAt,
      trigger: run.trigger,
      postureSnapshotId: run.postureSnapshotId,
      inputHash: run.inputHash ?? null,
      resultHash: sha256Hex(canonicalJson({ summary: run.summary, results: run.results })),
      rulesetVersion: run.rulesetVersion,
      lawBaselineVersion: run.lawBaselineVersion,
    },
    laws,
    templates,
  };
}

/** 리포트 머리말용 한 줄씩의 텍스트 */
export function provenanceLines(p: Provenance): string[] {
  const e = p.evaluation;
  return [
    `평가 ${e.id} (${e.executedAt}, 트리거 ${e.trigger}) / 현황 스냅샷 ${e.postureSnapshotId}`,
    `규칙셋 ${e.rulesetVersion} / 법령 기준 ${e.lawBaselineVersion}`,
    `평가 입력 해시 ${e.inputHash ? e.inputHash.slice(0, 16) : '기록 없음(이전 버전 평가)'} / 결과 해시 ${e.resultHash.slice(0, 16)}`,
    `법령 스냅샷: ${p.laws.length > 0 ? p.laws.map((l) => `${l.lawId} ${l.versionKey} [${l.docHash}]`).join(', ') : '없음'}`,
    `승인 템플릿: ${p.templates.length > 0 ? p.templates.map((t) => `${t.lawId} ${t.versionKey}`).join(', ') : '없음'}`,
    `출처 요약 생성: ${p.generatedAt}`,
  ];
}
