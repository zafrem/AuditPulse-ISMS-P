import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { SAMPLES_DIR } from './paths.js';
import { FACT_SCHEMA, FACT_SCHEMA_VERSION, validatePosturePatch } from './engine/schema.js';
import { parseStructuredConfig, runCloudConnectorMock } from './engine/configParser.js';
import { runDeterministicEvaluation } from './engine/evaluator.js';
import { readLawMarkdownContent } from './engine/lawSync.js';
import { runLawSync } from './engine/lawPipeline.js';
import { validateRule } from './engine/ruleValidation.js';
import { computeCoverage, loadControlMaster } from './engine/controls.js';
import { OVERRIDE_REASON_CODES, mergeFacts } from './engine/merge.js';
import type { EvaluationRule, OverrideReasonCode } from './types.js';
import { generatePdfReport } from './reports/pdf.js';
import { generateCsvReport, generateExcelReport } from './reports/excel.js';
import { generateJsonReport, generateMarkdownReport } from './reports/text.js';
import { ALL_ROLES, AUDIT_READ_ROLES, COMPLIANCE_ROLES, WRITE_POSTURE_ROLES, actorName, authorize } from './auth.js';
import type { AuditPulseStore } from './db.js';
import type { ContinuousMonitor } from './scheduler.js';
import type { AgentManagerCore } from './agentManager.js';

export function createApiRouter(
  store: AuditPulseStore,
  monitor: ContinuousMonitor,
  agentManager?: AgentManagerCore,
): express.Router {
  const router = express.Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 20 * 1024 * 1024 },
  });

  // 1. 정형 스키마 정의 조회 (UI 동적 렌더링용)
  router.get('/schema', authorize(...ALL_ROLES), (req, res) => {
    res.json({
      schemaVersion: FACT_SCHEMA_VERSION,
      fields: FACT_SCHEMA,
    });
  });

  // 2. 현재 회사 현황 스냅샷 조회
  router.get('/posture', authorize(...ALL_ROLES), (req, res) => {
    res.json(store.getCurrentPosture());
  });

  // 3. 정형 웹 폼 현황 업데이트 + 즉시 자동 재평가
  router.put('/posture', authorize(...WRITE_POSTURE_ROLES), (req, res) => {
    const body = req.body as {
      companyName?: string;
      facts?: Record<string, unknown>;
      overrides?: Record<string, string>;
    };
    const current = store.getCurrentPosture();
    const now = new Date().toISOString();

    const { updates, errors } = validatePosturePatch(body.facts ?? {}, 'WEB_FORM');
    if (errors.length > 0) {
      res.status(400).json({ message: '정형 스키마 검증 실패', errors });
      return;
    }

    // 자동 수집값을 수동으로 덮어쓰려면 사유 코드(Enum)가 필요하다. (FR-INP-005)
    const overrides: Record<string, OverrideReasonCode> = {};
    for (const [key, code] of Object.entries(body.overrides ?? {})) {
      if (!OVERRIDE_REASON_CODES.includes(code as OverrideReasonCode)) {
        res.status(400).json({
          message: `허용되지 않은 오버라이드 사유 코드입니다: ${code}`,
          allowedReasonCodes: OVERRIDE_REASON_CODES,
        });
        return;
      }
      overrides[key] = code as OverrideReasonCode;
    }

    const merged = mergeFacts(current.facts, updates, { actor: actorName(req), overrides });
    if (merged.conflicts.length > 0) {
      res.status(409).json({
        message: '자동 수집값과 다른 수동 입력입니다. 덮어쓰려면 필드별 사유 코드를 선택하세요.',
        conflicts: merged.conflicts,
        allowedReasonCodes: OVERRIDE_REASON_CODES,
      });
      return;
    }

    const updatedSnapshot = {
      ...current,
      id: `posture-${Date.now()}`,
      companyName:
        typeof body.companyName === 'string' && body.companyName.trim().length > 0
          ? body.companyName.trim()
          : current.companyName,
      updatedAt: now,
      facts: merged.facts,
    };

    store.savePostureSnapshot(updatedSnapshot);
    store.addAuditLog(
      actorName(req),
      'POSTURE_UPDATED',
      updatedSnapshot.id,
      `웹 폼 정형 입력 ${merged.applied.length + merged.overridden.length}개 필드 갱신`,
    );
    for (const key of merged.overridden) {
      const ov = merged.facts[key].override;
      store.addAuditLog(
        actorName(req),
        'FACT_OVERRIDDEN',
        key,
        `자동 수집값(${JSON.stringify(ov?.previous.value)}, ${ov?.previous.source}) → 수동값(${JSON.stringify(merged.facts[key].value)}), 사유=${ov?.reasonCode}, 만료=${ov?.expiresAt.slice(0, 10)}`,
      );
    }

    const evaluation = monitor.executeEvaluation('POSTURE_UPDATE', actorName(req));
    res.json({ posture: updatedSnapshot, evaluation });
  });

  // 4. 인프라/보안 설정 파일(JSON/YAML) 업로드 임포트 + 즉시 자동 재평가
  router.post('/posture/import', authorize(...WRITE_POSTURE_ROLES), upload.single('file'), (req, res) => {
    let rawText = '';
    let format: 'json' | 'yaml' = 'json';

    if (req.file) {
      rawText = req.file.buffer.toString('utf-8');
      format = /\.ya?ml$/i.test(req.file.originalname) ? 'yaml' : 'json';
    } else if (typeof req.body?.content === 'string') {
      rawText = req.body.content;
      format = req.body.format === 'yaml' ? 'yaml' : 'json';
    } else {
      res.status(400).json({ message: 'JSON 또는 YAML 설정 파일(또는 content)을 제공해야 합니다.' });
      return;
    }

    const parsed = parseStructuredConfig(rawText, format, 'CONFIG_FILE_UPLOAD');
    if (parsed.errors.length > 0) {
      res.status(400).json({ message: '설정 파일 스키마 검증 실패', errors: parsed.errors, warnings: parsed.warnings });
      return;
    }

    const current = store.getCurrentPosture();
    // 파일 임포트는 필드별 사유를 받을 수 없으므로, 신선한 자동 수집값과 충돌하는 항목은 건너뛰고 보고한다.
    const merged = mergeFacts(current.facts, parsed.updates, { actor: actorName(req) });
    const updatedSnapshot = {
      ...current,
      id: `posture-${Date.now()}`,
      companyName: parsed.companyName ?? current.companyName,
      updatedAt: new Date().toISOString(),
      facts: merged.facts,
    };

    store.savePostureSnapshot(updatedSnapshot);
    store.addAuditLog(
      actorName(req),
      'CONFIG_IMPORTED',
      updatedSnapshot.id,
      `${format.toUpperCase()} 설정 파일 자동 매핑 ${merged.applied.length}/${parsed.mappedCount}개 필드 적용, 자동수집값과 충돌로 제외 ${merged.conflicts.length}개`,
    );

    const evaluation = monitor.executeEvaluation('POSTURE_UPDATE', actorName(req));
    res.json({
      mappedCount: parsed.mappedCount,
      appliedCount: merged.applied.length,
      conflicts: merged.conflicts,
      warnings: [
        ...parsed.warnings,
        ...merged.conflicts.map(
          (c) => `${c.factKey}: 신선한 자동 수집값(${c.autoSource})과 달라 반영하지 않았습니다. 웹 폼에서 사유 코드와 함께 덮어쓰세요.`,
        ),
      ],
      posture: updatedSnapshot,
      evaluation,
    });
  });

  // 5. 읽기 전용 클라우드 커넥터 자동 수집 실행
  router.post('/posture/connector/cloud', authorize(...COMPLIANCE_ROLES), (req, res) => {
    const parsed = runCloudConnectorMock();
    const current = store.getCurrentPosture();
    const merged = mergeFacts(current.facts, parsed.updates, { actor: actorName(req) });
    const updatedSnapshot = {
      ...current,
      id: `posture-${Date.now()}`,
      updatedAt: new Date().toISOString(),
      facts: merged.facts,
    };

    store.savePostureSnapshot(updatedSnapshot);
    store.addAuditLog(
      actorName(req),
      'CONNECTOR_SYNC',
      updatedSnapshot.id,
      `클라우드(AWS Read-Only Mock) 설정 ${parsed.mappedCount}개 항목 자동 수집`,
    );

    const evaluation = monitor.executeEvaluation('POSTURE_UPDATE', actorName(req));
    res.json({
      mappedCount: parsed.mappedCount,
      posture: updatedSnapshot,
      evaluation,
    });
  });

  // 6. 증적 파일 및 유효기간 메타데이터 등록 + SHA-256 해시 기록 + 즉시 자동 재평가
  router.post('/posture/evidence', authorize(...WRITE_POSTURE_ROLES), upload.single('file'), (req, res) => {
    const { factKey, documentType, approvedDate, renewalCycleDays, owner, fileName: fallbackFileName } = req.body as Record<
      string,
      string | undefined
    >;

    if (!factKey || !approvedDate || !/^\d{4}-\d{2}-\d{2}$/.test(approvedDate)) {
      res.status(400).json({ message: 'factKey 및 승인일(YYYY-MM-DD)은 필수 항목입니다.' });
      return;
    }

    const cycleDays = Number(renewalCycleDays ?? 365);
    if (!Number.isInteger(cycleDays) || cycleDays < 1 || cycleDays > 1825) {
      res.status(400).json({ message: '유효기간(renewalCycleDays)은 1~1825 사이의 정수여야 합니다.' });
      return;
    }

    const fileName = req.file?.originalname ?? fallbackFileName ?? `${factKey}_증적_${approvedDate}.pdf`;
    const fileBuffer = req.file?.buffer ?? Buffer.from(`${factKey}:${approvedDate}:${fileName}`, 'utf-8');
    const sha256 = crypto.createHash('sha256').update(fileBuffer).digest('hex');

    const storedName = `${Date.now()}-${sha256.slice(0, 12)}-${fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const storedPath = path.join(store.evidenceDir, storedName);
    if (req.file) {
      fs.writeFileSync(storedPath, fileBuffer);
    }

    const current = store.getCurrentPosture();
    const now = new Date().toISOString();
    const evidenceRecord = {
      id: `ev-${Date.now()}`,
      factKey,
      fileName,
      documentType: documentType || 'GENERAL_EVIDENCE',
      approvedDate,
      renewalCycleDays: cycleDays,
      owner: owner || '보안담당자',
      sha256,
      uploadedAt: now,
      storedPath: req.file ? storedPath : undefined,
    };

    const updatedSnapshot = {
      ...current,
      id: `posture-${Date.now()}`,
      updatedAt: now,
      evidences: {
        ...current.evidences,
        [factKey]: evidenceRecord,
      },
    };

    store.savePostureSnapshot(updatedSnapshot);
    store.addAuditLog(
      actorName(req),
      'EVIDENCE_UPLOADED',
      factKey,
      `파일=${fileName}, 승인일=${approvedDate}, 주기=${cycleDays}일, SHA256=${sha256.slice(0, 12)}`,
    );

    const evaluation = monitor.executeEvaluation('POSTURE_UPDATE', actorName(req));
    res.json({ evidence: evidenceRecord, posture: updatedSnapshot, evaluation });
  });

  // 7. 평가 실행 이력 및 최신 결과 조회
  router.get('/evaluations', authorize(...ALL_ROLES), (req, res) => {
    const latest = store.getLatestEvaluationRun();
    const history = store.listEvaluationRuns(25);
    res.json({ latest, history });
  });

  router.get('/evaluations/:id', authorize(...ALL_ROLES), (req, res) => {
    const run =
      req.params.id === 'latest' ? store.getLatestEvaluationRun() : store.getEvaluationRunById(String(req.params.id));
    if (!run) {
      res.status(404).json({ message: '평가 스냅샷을 찾을 수 없습니다.' });
      return;
    }
    res.json(run);
  });

  // 8. 즉시 평가 실행
  router.post('/evaluations/run', authorize(...COMPLIANCE_ROLES), (req, res) => {
    const run = monitor.executeEvaluation('MANUAL', actorName(req));
    res.json(run);
  });

  // 9. 멀티포맷 리포트 다운로드 (PDF / Excel / CSV / JSON / Markdown)
  router.get('/reports/:evalId', authorize(...ALL_ROLES), async (req, res) => {
    const format = String(req.query.format ?? 'pdf').toLowerCase();
    const run =
      req.params.evalId === 'latest' ? store.getLatestEvaluationRun() : store.getEvaluationRunById(String(req.params.evalId));

    if (!run) {
      res.status(404).json({ message: '리포트를 생성할 평가 결과가 없습니다.' });
      return;
    }

    const lawBaselines = store.getLawBaselines();
    const baseName = `AuditPulse-ISMSP-${run.id}`;

    try {
      if (format === 'pdf') {
        const pdfBuffer = await generatePdfReport(run, lawBaselines);
        store.addAuditLog(actorName(req), 'REPORT_EXPORTED', run.id, 'format=PDF');
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${baseName}.pdf"`);
        res.send(pdfBuffer);
        return;
      }

      if (format === 'xlsx' || format === 'excel') {
        const xlsxBuffer = await generateExcelReport(run, lawBaselines);
        store.addAuditLog(actorName(req), 'REPORT_EXPORTED', run.id, 'format=XLSX');
        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        res.setHeader('Content-Disposition', `attachment; filename="${baseName}.xlsx"`);
        res.send(xlsxBuffer);
        return;
      }

      if (format === 'csv') {
        const csv = generateCsvReport(run);
        store.addAuditLog(actorName(req), 'REPORT_EXPORTED', run.id, 'format=CSV');
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${baseName}.csv"`);
        res.send(csv);
        return;
      }

      if (format === 'md' || format === 'markdown') {
        const md = generateMarkdownReport(run, lawBaselines);
        store.addAuditLog(actorName(req), 'REPORT_EXPORTED', run.id, 'format=MARKDOWN');
        res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${baseName}.md"`);
        res.send(md);
        return;
      }

      if (format === 'json') {
        const json = generateJsonReport(run, lawBaselines);
        store.addAuditLog(actorName(req), 'REPORT_EXPORTED', run.id, 'format=JSON');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${baseName}.json"`);
        res.send(json);
        return;
      }

      res.status(400).json({ message: '지원 포맷: pdf, xlsx, csv, json, md' });
    } catch (err) {
      res.status(500).json({ message: `리포트 생성 중 오류 발생: ${(err as Error).message}` });
    }
  });

  // 9-1. 통제항목 커버리지: docs/ismsp-controls.csv(공식 목록)가 있을 때 마스터 대비 규칙·자동수집 현황 계산
  router.get('/coverage', authorize(...ALL_ROLES), (req, res) => {
    res.json(computeCoverage(store.getAllRules(), loadControlMaster()));
  });

  // 10. 법령 기준, 활성 규칙, HITL 승인 대기 초안 조회
  router.get('/laws', authorize(...ALL_ROLES), (req, res) => {
    res.json({
      rulesetVersion: store.getMeta('ruleset_version', '2026.1.0'),
      lawBaselineVersion: store.getMeta('law_baseline_version', '2026-Q4-BASELINE'),
      baselines: store.getLawBaselines(),
      rules: store.getAllRules(),
      proposals: store.getProposals(),
    });
  });

  // 10-1. 로컬 Markdown 법령 원문 조회
  router.get('/laws/:lawId/markdown', authorize(...ALL_ROLES), (req, res) => {
    const doc = readLawMarkdownContent(String(req.params.lawId));
    if (!doc) {
      res.status(404).json({ message: '로컬 법령 Markdown 파일을 찾을 수 없습니다.' });
      return;
    }
    res.json(doc);
  });

  // 11. 법령 동기화 및 개정 감지(Diff) → 규칙 초안 생성
  router.post('/laws/sync', authorize(...COMPLIANCE_ROLES), async (req, res) => {
    const simulate = req.query.simulate === 'true' || req.body?.simulate === true;
    try {
      res.json(await runLawSync(store, { simulate, actor: actorName(req) }));
    } catch (err) {
      store.addAuditLog(actorName(req), 'LAW_SYNC_FAILED', 'law-sync', String(err));
      res.status(502).json({ message: `법령 동기화 실패: ${(err as Error).message}` });
    }
  });

  // 11-1. 감지된 법령 조문 변경 이력과 영향받는 규칙(영향도 리포트)
  router.get('/laws/changes', authorize(...ALL_ROLES), (req, res) => {
    res.json({ changeSets: store.listLawChangeSets(30) });
  });

  // 11-2. 규칙 초안 수동 편집 + 스키마 검증 (FR-LAW-007). 편집 후에야 needsManualEdit 초안을 승인할 수 있다.
  router.patch('/laws/proposals/:id', authorize(...COMPLIANCE_ROLES), (req, res) => {
    const proposal = store.getProposalById(String(req.params.id));
    if (!proposal || proposal.status !== 'PENDING') {
      res.status(404).json({ message: '편집 가능한 (승인 대기) 규칙 초안을 찾을 수 없습니다.' });
      return;
    }
    const patch = (req.body ?? {}) as Partial<EvaluationRule>;
    const allowed: Array<keyof EvaluationRule> = [
      'title', 'severity', 'evaluation', 'applicability', 'evidenceRequirement', 'remediation', 'lawReferences',
    ];
    const edited: EvaluationRule = { ...proposal.proposedRule, status: 'DRAFT' };
    for (const key of allowed) {
      if (key in patch) (edited as unknown as Record<string, unknown>)[key] = patch[key];
    }
    const errors = validateRule(edited);
    if (errors.length > 0) {
      res.status(400).json({ message: '규칙 스키마 검증 실패', errors });
      return;
    }
    const updated = { ...proposal, proposedRule: edited, needsManualEdit: false, validationErrors: undefined };
    store.saveProposal(updated);
    store.addAuditLog(actorName(req), 'RULE_DRAFT_EDITED', edited.ruleId, `초안 ${proposal.id} 수동 편집(${Object.keys(patch).join(', ')})`);
    res.json({ proposal: updated });
  });

  // 12. HITL 승인 전 영향도 시뮬레이션 (Dry-Run)
  router.post('/laws/proposals/:id/dry-run', authorize(...COMPLIANCE_ROLES), (req, res) => {
    const proposal = store.getProposalById(String(req.params.id));
    if (!proposal) {
      res.status(404).json({ message: '규칙 초안을 찾을 수 없습니다.' });
      return;
    }

    const posture = store.getCurrentPosture();
    const currentRun = store.getLatestEvaluationRun();
    const simulatedRules = store
      .getAllRules()
      .map((r) => (r.ruleId === proposal.proposedRule.ruleId ? { ...proposal.proposedRule, status: 'ACTIVE' as const } : r));

    const simulated = runDeterministicEvaluation({
      posture,
      rules: simulatedRules,
      trigger: 'MANUAL',
      rulesetVersion: 'DRY-RUN',
      lawBaselineVersion: store.getMeta('law_baseline_version'),
      previousComplianceRate: currentRun?.summary.complianceRate ?? null,
    });

    const targetResult = simulated.results.find((r) => r.ruleId === proposal.proposedRule.ruleId);
    const beforeResult = currentRun?.results.find((r) => r.ruleId === proposal.proposedRule.ruleId);

    res.json({
      proposalId: proposal.id,
      currentComplianceRate: currentRun?.summary.complianceRate ?? null,
      projectedComplianceRate: simulated.summary.complianceRate,
      deltaRate: simulated.summary.deltaRate,
      beforeStatus: beforeResult?.status ?? null,
      projectedStatus: targetResult?.status ?? null,
      projectedReason: targetResult?.reason ?? '',
    });
  });

  // 13. HITL 규칙 초안 승인 → ACTIVE 반영 → 자동 재평가
  router.post('/laws/proposals/:id/approve', authorize(...COMPLIANCE_ROLES), (req, res) => {
    const proposal = store.getProposalById(String(req.params.id));
    if (!proposal || proposal.status !== 'PENDING') {
      res.status(404).json({ message: '승인 대기 중인 규칙 초안을 찾을 수 없습니다.' });
      return;
    }

    if (proposal.needsManualEdit) {
      res.status(409).json({
        message: '평가 조건을 자동으로 도출하지 못한 초안입니다. 규칙을 편집·검토(PATCH)한 뒤 승인하십시오.',
      });
      return;
    }
    const draftErrors = validateRule({ ...proposal.proposedRule, status: 'DRAFT' });
    if (draftErrors.length > 0) {
      res.status(400).json({ message: '규칙 스키마 검증 실패로 승인할 수 없습니다.', errors: draftErrors });
      return;
    }

    const now = new Date().toISOString();
    const activatedRule = {
      ...proposal.proposedRule,
      status: 'ACTIVE' as const,
      version: `${proposal.proposedRule.version.replace(/-draft.*/, '')}-rev${now.slice(5, 10).replace('-', '')}`,
    };

    store.upsertRule(activatedRule);
    const updatedProposal = {
      ...proposal,
      status: 'APPROVED' as const,
      reviewedBy: actorName(req),
      reviewedAt: now,
      reviewNote: typeof req.body?.note === 'string' ? req.body.note : '관리자 검토 후 승인 반영',
    };
    store.saveProposal(updatedProposal);

    const newRulesetVer = `2026.${Date.now().toString().slice(-4)}`;
    store.setMeta('ruleset_version', newRulesetVer);
    store.addAuditLog(
      actorName(req),
      'RULE_PROPOSAL_APPROVED',
      activatedRule.ruleId,
      `초안 ${proposal.id} 승인 및 규칙셋 ${newRulesetVer} 활성화`,
    );

    const evaluation = monitor.executeEvaluation('RULE_APPROVED', actorName(req));
    res.json({ proposal: updatedProposal, rule: activatedRule, evaluation });
  });

  // 14. HITL 규칙 초안 반려
  router.post('/laws/proposals/:id/reject', authorize(...COMPLIANCE_ROLES), (req, res) => {
    const proposal = store.getProposalById(String(req.params.id));
    if (!proposal || proposal.status !== 'PENDING') {
      res.status(404).json({ message: '승인 대기 중인 규칙 초안을 찾을 수 없습니다.' });
      return;
    }

    const updatedProposal = {
      ...proposal,
      status: 'REJECTED' as const,
      reviewedBy: actorName(req),
      reviewedAt: new Date().toISOString(),
      reviewNote: typeof req.body?.note === 'string' && req.body.note.trim() ? req.body.note.trim() : '관리자 반려',
    };
    store.saveProposal(updatedProposal);
    store.addAuditLog(actorName(req), 'RULE_PROPOSAL_REJECTED', proposal.id, updatedProposal.reviewNote);

    res.json({ proposal: updatedProposal });
  });

  // 15. 상시 분석 스케줄러 조회 및 설정
  router.get('/scheduler', authorize(...ALL_ROLES), (req, res) => {
    res.json(monitor.getStatus());
  });

  router.patch('/scheduler', authorize('SYSTEM_ADMIN'), (req, res) => {
    const { enabled, intervalSeconds } = req.body as { enabled?: boolean; intervalSeconds?: number };
    const status = monitor.configure({ enabled, intervalSeconds }, actorName(req));
    res.json(status);
  });

  // 16. 감사 로그 조회
  router.get('/audit-logs', authorize(...AUDIT_READ_ROLES), (req, res) => {
    res.json({ logs: store.getAuditLogs(100) });
  });

  // 16-1. 분산 에이전트 현황, 보수적 집계 결과, 최근 Protobuf 수신 로그 조회
  router.get('/agents', authorize(...ALL_ROLES), (req, res) => {
    agentManager?.markStaleAgentsOffline();
    const agents = store.listAgents().map(({ sessionToken: _hidden, ...safe }) => safe);
    const aggregatedFacts = agentManager ? agentManager.getAggregatedFacts() : [];
    const recentReports = store.listAgentReports(30);
    res.json({
      grpcPort: agentManager?.boundPort ?? Number(process.env.GRPC_PORT ?? 50051),
      protoPackage: 'auditpulse.agent.v1.AgentManager',
      agents,
      aggregatedFacts,
      recentReports,
    });
  });

  // 16-2. 특정 에이전트에 원격 즉시 수집 명령(COLLECT_NOW) 하달
  router.post('/agents/:agentId/collect-now', authorize(...COMPLIANCE_ROLES), (req, res) => {
    if (!agentManager) {
      res.status(503).json({ message: 'Agent Manager가 초기화되지 않았습니다.' });
      return;
    }
    try {
      const cmd = agentManager.queueCollectNow(String(req.params.agentId), actorName(req));
      res.json({ command: cmd });
    } catch (err) {
      res.status(404).json({ message: (err as Error).message });
    }
  });

  // 17. 샘플 설정 파일 조회 (원클릭 테스트용)
  router.get('/samples/:name', authorize(...ALL_ROLES), (req, res) => {
    const allowed: Record<string, string> = {
      'aws-json': 'aws-infra-sample.json',
      'infra-yaml': 'infra-config-sample.yaml',
    };
    const fileName = allowed[String(req.params.name)];
    if (!fileName) {
      res.status(404).json({ message: '샘플을 찾을 수 없습니다.' });
      return;
    }
    const samplePath = path.join(SAMPLES_DIR, fileName);
    if (!fs.existsSync(samplePath)) {
      res.status(404).json({ message: '샘플 파일이 존재하지 않습니다.' });
      return;
    }
    res.json({
      fileName,
      format: fileName.endsWith('.yaml') ? 'yaml' : 'json',
      content: fs.readFileSync(samplePath, 'utf-8'),
    });
  });

  return router;
}
