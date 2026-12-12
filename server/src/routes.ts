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
import { apiKeyPresent, getRuntimeLlmSettings, saveLlmSettings } from './engine/llm.js';
import { approveTemplate, checklistToMarkdown, fillTemplates, generateLawTemplate, listTemplates, readTemplate } from './engine/lawTemplate.js';
import { getLlmUsage } from './engine/llm.js';
import { verifyAuditExport } from './auditExport.js';
import { ENVIRONMENTS, recommendInventory, SYSTEM_TYPES, validateInventoryInput } from './engine/inventory.js';
import { buildProvenance } from './engine/provenance.js';
import { lawGapReportToMarkdown, runLawGapAnalysis } from './engine/lawGapAnalysis.js';
import { computeCoverage, loadControlMaster } from './engine/controls.js';
import {
  evaluateFrameworkFromRun,
  generateFrameworkMarkdownReport,
  getFrameworkPack,
  listFrameworkPacks,
} from './engine/frameworks.js';
import {
  evaluateMappedPolicy,
  mapInternalPolicyClauses,
  publishInternalPolicyFrameworkPack,
  SAMPLE_INTERNAL_POLICY_NAME,
  SAMPLE_INTERNAL_POLICY_TEXT,
  type MappedPolicyClause,
} from './engine/policyMapper.js';
import { buildCertificationPackage, generateCertificationExcel, generateCertificationMarkdown } from './reports/certification.js';
import { OVERRIDE_REASON_CODES, mergeFacts } from './engine/merge.js';
import type { EvaluationRule, OverrideReasonCode } from './types.js';
import { generatePdfReport } from './reports/pdf.js';
import { generateCsvReport, generateExcelReport } from './reports/excel.js';
import { generateJsonReport, generateMarkdownReport } from './reports/text.js';
import {
  buildContinuousOpsReport,
  generateContinuousOpsExcel,
  generateContinuousOpsMarkdown,
} from './reports/continuous.js';
import { ALL_ROLES, AUDIT_READ_ROLES, COMPLIANCE_ROLES, WRITE_POSTURE_ROLES, actorName, authorize } from './auth.js';
import type { AuditPulseStore } from './db.js';
import type { ContinuousMonitor } from './scheduler.js';
import type { AgentManagerCore } from './agentManager.js';
import { sortAndSummarizeActionItems, syncActionItemsFromEvaluation } from './engine/actions.js';
import { decryptBuffer, encryptBuffer, isEncryptedPayload, resolveEvidenceKey } from './engine/crypto.js';
import {
  NotificationDispatcher,
  loadNotificationSettings,
  maskWebhookUrl,
  saveNotificationSettings,
} from './engine/notifications.js';
import type { ActionItemStatus, NotificationSettings } from './types.js';

export function createApiRouter(
  store: AuditPulseStore,
  monitor: ContinuousMonitor,
  agentManager?: AgentManagerCore,
  notifier: NotificationDispatcher = new NotificationDispatcher(store),
): express.Router {
  const router = express.Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 20 * 1024 * 1024 },
  });

  // 0. 현재 인증 사용자/역할 조회 (운영 모드 토큰 로그인 UI 연동)
  router.get('/auth/me', authorize(...ALL_ROLES), (req, res) => {
    res.json({
      authEnabled: Boolean(process.env.AUDITPULSE_API_TOKENS?.trim()),
      actor: req.actor ?? { name: 'dev-local', role: 'SYSTEM_ADMIN' },
    });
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

  // 6. 증적 파일 및 유효기간 메타데이터 등록 + AES-256-GCM 암호화 저장 + SHA-256 해시 기록 + 즉시 자동 재평가
  const ALLOWED_EVIDENCE_EXTS = new Set([
    '.pdf', '.png', '.jpg', '.jpeg', '.xlsx', '.xls', '.csv', '.txt', '.md', '.json', '.yaml', '.yml', '.docx', '.pptx',
  ]);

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
    const ext = path.extname(fileName).toLowerCase();
    if (req.file && ext && !ALLOWED_EVIDENCE_EXTS.has(ext)) {
      res.status(400).json({ message: `허용되지 않는 증적 파일 확장자입니다: ${ext}` });
      return;
    }

    const fileBuffer = req.file?.buffer ?? Buffer.from(`${factKey}:${approvedDate}:${fileName}`, 'utf-8');
    const sha256 = crypto.createHash('sha256').update(fileBuffer).digest('hex');

    const storedName = `${Date.now()}-${sha256.slice(0, 12)}-${fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}.enc`;
    const storedPath = path.join(store.evidenceDir, storedName);
    let encrypted = false;
    if (req.file) {
      const encKey = resolveEvidenceKey(store.dataDir);
      const cipherBuf = encryptBuffer(fileBuffer, encKey);
      fs.writeFileSync(storedPath, cipherBuf, { mode: 0o600 });
      encrypted = true;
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
      encrypted,
      mimeType: req.file?.mimetype || 'application/octet-stream',
      fileSize: req.file?.size ?? fileBuffer.length,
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
      `파일=${fileName}, 암호화=${encrypted ? 'AES-256-GCM' : 'METADATA_ONLY'}, 승인일=${approvedDate}, 주기=${cycleDays}일, SHA256=${sha256.slice(0, 12)}`,
    );

    const evaluation = monitor.executeEvaluation('POSTURE_UPDATE', actorName(req));
    res.json({ evidence: evidenceRecord, posture: updatedSnapshot, evaluation });
  });

  // 6-1. 암호화 저장된 증적 파일 복호화·무결성 검증 후 다운로드 (NFR-SEC-001)
  router.get('/posture/evidence/:factKey/download', authorize(...AUDIT_READ_ROLES), (req, res) => {
    const factKey = String(req.params.factKey);
    const current = store.getCurrentPosture();
    const ev = current.evidences[factKey];
    if (!ev || !ev.storedPath || !fs.existsSync(ev.storedPath)) {
      res.status(404).json({ message: '저장된 증적 파일을 찾을 수 없습니다(메타데이터 전용 항목이거나 파일 없음).' });
      return;
    }
    try {
      const rawOnDisk = fs.readFileSync(ev.storedPath);
      const plaintext =
        ev.encrypted || isEncryptedPayload(rawOnDisk)
          ? decryptBuffer(rawOnDisk, resolveEvidenceKey(store.dataDir))
          : rawOnDisk;
      const actualHash = crypto.createHash('sha256').update(plaintext).digest('hex');
      if (actualHash !== ev.sha256) {
        store.addAuditLog(actorName(req), 'EVIDENCE_TAMPER_DETECTED', factKey, `expected=${ev.sha256.slice(0, 12)}, actual=${actualHash.slice(0, 12)}`);
        res.status(500).json({ message: '증적 파일 무결성(SHA-256) 검증에 실패했습니다.' });
        return;
      }
      store.addAuditLog(actorName(req), 'EVIDENCE_DOWNLOADED', factKey, `파일=${ev.fileName}`);
      const safeName = ev.fileName.replace(/["\r\n]/g, '_');
      res.setHeader('Content-Type', ev.mimeType || 'application/octet-stream');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeName)}`);
      res.send(plaintext);
    } catch (err) {
      res.status(500).json({ message: `증적 복호화 실패: ${(err as Error).message}` });
    }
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

  // 8-1. ISMS-P 심사 제출 자료: 운영현황 + 관리체계 명세서 + 기준별 이행 증적 (xlsx | md | json)
  router.get('/certification/package', authorize(...AUDIT_READ_ROLES), async (req, res) => {
    const run = store.getLatestEvaluationRun();
    if (!run) {
      res.status(404).json({ message: '생성할 평가 결과가 없습니다. 먼저 평가를 실행하세요.' });
      return;
    }
    const pkg = buildCertificationPackage({
      run,
      rules: store.getAllRules(),
      master: loadControlMaster(),
      agents: store.listAgents().map(({ sessionToken: _hidden, ...safe }) => safe),
      observations: store.listAllAgentFactObservations(),
      baselines: store.getLawBaselines(),
      provenance: buildProvenance(store, run),
    });
    const format = String(req.query.format ?? 'xlsx').toLowerCase();
    const baseName = `AuditPulse-certification-${run.id}`;
    store.addAuditLog(actorName(req), 'CERTIFICATION_PACKAGE_EXPORTED', run.id, `format=${format}`);
    if (format === 'xlsx') {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${baseName}.xlsx"`);
      res.send(await generateCertificationExcel(pkg));
    } else if (format === 'md') {
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${baseName}.md"`);
      res.send(generateCertificationMarkdown(pkg));
    } else if (format === 'json') {
      res.json(pkg);
    } else {
      res.status(400).json({ message: '지원 포맷: xlsx, md, json' });
    }
  });

  // 8-2. 멀티 프레임워크 팩 목록 · 실시간 Crosswalk 평가 · 프레임워크별 리포트 (ISMS-P / ISO 27001 / SOC 2 등)
  router.get('/frameworks', authorize(...ALL_ROLES), (_req, res) => {
    const packs = listFrameworkPacks();
    const latest = store.getLatestEvaluationRun();
    const frameworks = packs.map((pack) => {
      const projection = latest ? evaluateFrameworkFromRun(pack, latest) : null;
      return {
        id: pack.manifest.id,
        name: pack.manifest.name,
        shortName: pack.manifest.shortName,
        version: pack.manifest.version,
        jurisdiction: pack.manifest.jurisdiction,
        category: pack.manifest.category,
        isDefault: Boolean(pack.manifest.isDefault),
        description: pack.manifest.description,
        totalControls: pack.controls.length,
        domains: pack.manifest.domains,
        summary: projection?.summary ?? null,
      };
    });
    res.json({ frameworks });
  });

  router.get('/frameworks/:id/evaluate', authorize(...ALL_ROLES), (req, res) => {
    const pack = getFrameworkPack(String(req.params.id));
    if (!pack) {
      res.status(404).json({ message: `프레임워크 팩을 찾을 수 없습니다: ${req.params.id}` });
      return;
    }
    const latest = store.getLatestEvaluationRun();
    if (!latest) {
      res.status(404).json({ message: '평가 결과가 없습니다.' });
      return;
    }
    res.json(evaluateFrameworkFromRun(pack, latest));
  });

  router.get('/frameworks/:id/report', authorize(...ALL_ROLES), (req, res) => {
    const pack = getFrameworkPack(String(req.params.id));
    if (!pack) {
      res.status(404).json({ message: `프레임워크 팩을 찾을 수 없습니다: ${req.params.id}` });
      return;
    }
    const latest = store.getLatestEvaluationRun();
    if (!latest) {
      res.status(404).json({ message: '리포트를 생성할 평가 결과가 없습니다.' });
      return;
    }
    const view = evaluateFrameworkFromRun(pack, latest);
    const provenance = buildProvenance(store, latest);
    const format = String(req.query.format ?? 'md').toLowerCase();
    const baseName = `AuditPulse-${pack.manifest.id}-${latest.id}`;
    store.addAuditLog(actorName(req), 'FRAMEWORK_REPORT_EXPORTED', pack.manifest.id, `eval=${latest.id}, format=${format}`);

    if (format === 'md' || format === 'markdown') {
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${baseName}.md"`);
      res.send(generateFrameworkMarkdownReport(view, provenance));
      return;
    }
    if (format === 'json') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${baseName}.json"`);
      res.json({ provenance, ...view });
      return;
    }
    res.status(400).json({ message: '지원 포맷: md, json' });
  });

  // 8-2b. 사내 보안정책 매핑 · 비교분석 워크벤치 (Claude LLM 해석 + 휴리스틱 폴백 + 결정론적 대조)
  interface StoredPolicyMapping {
    policyName: string;
    policyText: string;
    interpreterMode: 'CLAUDE_LLM' | 'HEURISTIC' | 'HYBRID';
    clauses: MappedPolicyClause[];
  }

  const loadStoredPolicyMapping = (): StoredPolicyMapping | null => {
    const raw = store.getMeta('internal_policy_mapping', '');
    if (!raw) return null;
    try {
      return JSON.parse(raw) as StoredPolicyMapping;
    } catch {
      return null;
    }
  };

  router.get('/policy-mapper/sample', authorize(...ALL_ROLES), (_req, res) => {
    res.json({
      policyName: SAMPLE_INTERNAL_POLICY_NAME,
      policyText: SAMPLE_INTERNAL_POLICY_TEXT,
      llmReady: apiKeyPresent() && getRuntimeLlmSettings().enabled,
    });
  });

  router.get('/policy-mapper/current', authorize(...ALL_ROLES), (_req, res) => {
    const saved = loadStoredPolicyMapping();
    const llmReady = apiKeyPresent() && getRuntimeLlmSettings().enabled;
    if (!saved) {
      res.json({ analysis: null, llmReady });
      return;
    }
    const latestRun = store.getLatestEvaluationRun();
    if (!latestRun) {
      res.json({ analysis: null, llmReady });
      return;
    }
    const analysis = evaluateMappedPolicy({
      ...saved,
      posture: store.getCurrentPosture(),
      latestRun,
      rules: store.getAllRules(),
      frameworkPacks: listFrameworkPacks(),
    });
    res.json({ analysis, llmReady });
  });

  router.post('/policy-mapper/analyze', authorize(...WRITE_POSTURE_ROLES), async (req, res) => {
    const body = (req.body ?? {}) as { policyName?: string; policyText?: string; useLlm?: boolean };
    const policyText = typeof body.policyText === 'string' ? body.policyText.trim() : '';
    if (policyText.length < 10) {
      res.status(400).json({ message: '분석할 사내 보안정책 내용을 10자 이상 입력해 주세요.' });
      return;
    }
    const policyName =
      typeof body.policyName === 'string' && body.policyName.trim()
        ? body.policyName.trim().slice(0, 120)
        : '사내 보안정책';
    const latestRun = store.getLatestEvaluationRun();
    if (!latestRun) {
      res.status(404).json({ message: '비교할 평가 결과가 아직 없습니다.' });
      return;
    }

    const rules = store.getAllRules();
    const { clauses, interpreterMode } = await mapInternalPolicyClauses(policyText, rules, {
      useLlm: body.useLlm !== false,
    });

    const stored: StoredPolicyMapping = { policyName, policyText, interpreterMode, clauses };
    store.setMeta('internal_policy_mapping', JSON.stringify(stored));
    store.addAuditLog(
      actorName(req),
      'POLICY_MAPPED',
      policyName,
      `mode=${interpreterMode}, clauses=${clauses.length}`,
    );

    const analysis = evaluateMappedPolicy({
      ...stored,
      posture: store.getCurrentPosture(),
      latestRun,
      rules,
      frameworkPacks: listFrameworkPacks(),
    });
    res.json({ analysis, llmReady: apiKeyPresent() && getRuntimeLlmSettings().enabled });
  });

  router.put('/policy-mapper/clauses', authorize(...WRITE_POSTURE_ROLES), (req, res) => {
    const saved = loadStoredPolicyMapping();
    const latestRun = store.getLatestEvaluationRun();
    if (!saved || !latestRun) {
      res.status(404).json({ message: '먼저 사내 보안정책 분석을 실행해 주세요.' });
      return;
    }
    const body = (req.body ?? {}) as { clauses?: MappedPolicyClause[] };
    if (!Array.isArray(body.clauses)) {
      res.status(400).json({ message: 'clauses 배열이 필요합니다.' });
      return;
    }
    const updated: StoredPolicyMapping = {
      ...saved,
      clauses: body.clauses.map((c) => ({ ...c, mappedBy: c.mappedBy === 'UNMAPPED' && c.condition ? 'MANUAL' : c.mappedBy })),
    };
    store.setMeta('internal_policy_mapping', JSON.stringify(updated));
    store.addAuditLog(actorName(req), 'POLICY_MAPPING_UPDATED', saved.policyName, `clauses=${updated.clauses.length}`);

    const analysis = evaluateMappedPolicy({
      ...updated,
      posture: store.getCurrentPosture(),
      latestRun,
      rules: store.getAllRules(),
      frameworkPacks: listFrameworkPacks(),
    });
    res.json({ analysis });
  });

  router.post('/policy-mapper/publish-pack', authorize(...COMPLIANCE_ROLES), (req, res) => {
    const saved = loadStoredPolicyMapping();
    const latestRun = store.getLatestEvaluationRun();
    if (!saved || !latestRun) {
      res.status(404).json({ message: '등록할 사내 보안정책 매핑 결과가 없습니다.' });
      return;
    }
    const analysis = evaluateMappedPolicy({
      ...saved,
      posture: store.getCurrentPosture(),
      latestRun,
      rules: store.getAllRules(),
      frameworkPacks: listFrameworkPacks(),
    });
    const published = publishInternalPolicyFrameworkPack(analysis);
    store.addAuditLog(
      actorName(req),
      'INTERNAL_POLICY_PACK_PUBLISHED',
      'internal-policy',
      `controls=${published.controlCount}, mappedRules=${published.mappedRuleCount}`,
    );
    res.json({ published, frameworkId: 'internal-policy' });
  });

  // 8-3. 상시 점검 운영 리포트 (추이 · 상태 이탈 Drift · 개선과제 · 증적 만료 캘린더 · 에이전트 가동성)
  router.get('/reports/continuous', authorize(...ALL_ROLES), async (req, res) => {
    const latestRun = store.getLatestEvaluationRun();
    if (!latestRun) {
      res.status(404).json({ message: '상시 점검 리포트를 생성할 평가 결과가 없습니다.' });
      return;
    }

    const rawDays = Number(req.query.days ?? 30);
    const periodDays = Number.isFinite(rawDays) ? Math.min(365, Math.max(1, Math.round(rawDays))) : 30;
    const format = String(req.query.format ?? 'xlsx').toLowerCase();

    agentManager?.markStaleAgentsOffline();
    if (store.listActionItems().length === 0) {
      syncActionItemsFromEvaluation(store, latestRun);
    }

    const now = new Date();
    const startMs = now.getTime() - periodDays * 24 * 60 * 60 * 1000;
    const allTrend = store.listEvaluationRuns(200);
    const inPeriod = allTrend.filter((t) => Date.parse(t.executedAt) >= startMs);
    // 기간 내 가장 오래된 평가를 기준선으로 사용 (단일 건이면 직전 평가로 폴백)
    const baselineMeta =
      inPeriod.length >= 2
        ? inPeriod[inPeriod.length - 1]
        : allTrend.length >= 2
          ? allTrend[1]
          : null;
    const baselineRun = baselineMeta ? store.getEvaluationRunById(baselineMeta.id) : null;

    let auditChainValid = true;
    const auditInfo = store.getAuditExportInfo();
    if (auditInfo.mode === 'file') {
      try {
        const verified = verifyAuditExport(auditInfo.file);
        const dbLast = store.getLastAuditLogId();
        auditChainValid = verified.ok && (verified.lastId ?? 0) >= dbLast;
      } catch {
        auditChainValid = false;
      }
    }

    const report = buildContinuousOpsReport({
      periodDays,
      now,
      latestRun,
      baselineRun,
      trend: allTrend,
      posture: store.getCurrentPosture(),
      agents: store.listAgents(),
      agentReports: store.listAgentReports(200),
      actions: store.listActionItems(),
      lawChanges: store.listLawChangeSets(50),
      proposals: store.getProposals(),
      auditChainValid,
      provenance: buildProvenance(store, latestRun),
    });

    const baseName = `AuditPulse-ContinuousOps-${periodDays}d-${now.toISOString().slice(0, 10)}`;
    store.addAuditLog(actorName(req), 'CONTINUOUS_REPORT_EXPORTED', latestRun.id, `days=${periodDays}, format=${format}`);

    try {
      if (format === 'xlsx' || format === 'excel') {
        const buf = await generateContinuousOpsExcel(report);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${baseName}.xlsx"`);
        res.send(buf);
        return;
      }
      if (format === 'md' || format === 'markdown') {
        res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${baseName}.md"`);
        res.send(generateContinuousOpsMarkdown(report));
        return;
      }
      if (format === 'json') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${baseName}.json"`);
        res.json(report);
        return;
      }
      res.status(400).json({ message: '지원 포맷: xlsx, md, json' });
    } catch (err) {
      res.status(500).json({ message: `상시 점검 리포트 생성 중 오류 발생: ${(err as Error).message}` });
    }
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
    const provenance = buildProvenance(store, run);
    const baseName = `AuditPulse-ISMSP-${run.id}`;

    try {
      if (format === 'pdf') {
        const pdfBuffer = await generatePdfReport(run, lawBaselines, provenance);
        store.addAuditLog(actorName(req), 'REPORT_EXPORTED', run.id, 'format=PDF');
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${baseName}.pdf"`);
        res.send(pdfBuffer);
        return;
      }

      if (format === 'xlsx' || format === 'excel') {
        const xlsxBuffer = await generateExcelReport(run, lawBaselines, provenance);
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
        const md = generateMarkdownReport(run, lawBaselines, provenance);
        store.addAuditLog(actorName(req), 'REPORT_EXPORTED', run.id, 'format=MARKDOWN');
        res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${baseName}.md"`);
        res.send(md);
        return;
      }

      if (format === 'json') {
        const json = generateJsonReport(run, lawBaselines, provenance);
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

  // 9-0. Claude API(LLM) 설정. API 키는 서버 환경변수/.env 로만 받고 이 API로는 읽거나 쓰지 않는다.
  router.get('/settings/llm', authorize(...ALL_ROLES), (req, res) => {
    res.json({ ...getRuntimeLlmSettings(), apiKeyConfigured: apiKeyPresent(), usage: getLlmUsage(store) });
  });

  router.put('/settings/llm', authorize('SYSTEM_ADMIN'), (req, res) => {
    const before = getRuntimeLlmSettings();
    const saved = saveLlmSettings(store, (req.body ?? {}) as Record<string, unknown>);
    store.addAuditLog(
      actorName(req),
      'LLM_SETTINGS_CHANGED',
      'llm',
      `enabled=${saved.enabled} model=${saved.model} effort=${saved.effort} allowCompanyData=${before.allowCompanyData}->${saved.allowCompanyData}`,
    );
    res.json({ ...saved, apiKeyConfigured: apiKeyPresent() });
  });

  // 9-0-1. 법령 조문 × 회사 설정 현황 대조 분석(AI 보조): 조문별 부합 여부와 체크포인트
  router.post('/analysis/law-gap', authorize(...COMPLIANCE_ROLES), async (req, res) => {
    const settings = getRuntimeLlmSettings();
    if (!apiKeyPresent() || !settings.enabled) {
      res.status(409).json({ message: 'Claude API 키(ANTHROPIC_API_KEY)가 없거나 LLM 기능이 꺼져 있습니다. 설정을 확인하세요.' });
      return;
    }
    if (!settings.allowCompanyData) {
      res.status(409).json({
        message:
          '회사 현황 전송이 허용되지 않았습니다. 이 분석은 설정값·판정 결과(회사명·증적 파일·개인정보 제외)를 Claude API로 전송합니다. 설정에서 allowCompanyData를 켠 뒤 실행하세요.',
      });
      return;
    }
    const run = store.getLatestEvaluationRun();
    if (!run) {
      res.status(404).json({ message: '먼저 평가를 실행하세요.' });
      return;
    }
    const lawIds = Array.isArray(req.body?.lawIds) ? (req.body.lawIds as unknown[]).map(String) : undefined;
    const report = await runLawGapAnalysis(store, run, { lawIds });
    store.saveAnalysisReport(report);
    store.addAuditLog(actorName(req), 'LAW_GAP_ANALYSIS_RUN', report.id, `laws=${report.lawsAnalyzed.join(',')} articles=${report.articles.length}`);
    res.json(report);
  });

  // 법령 점검 템플릿(회사 무관 공통본): 생성은 Claude(공개 법령·규칙 정의만 전송), 승인 후 모든 회사가 공유
  router.get('/templates', authorize(...ALL_ROLES), (req, res) => {
    res.json({
      templates: listTemplates().map((t) => ({
        lawId: t.lawId,
        draft: t.draft && { versionKey: t.draft.versionKey, generatedAt: t.draft.generatedAt, articles: t.draft.articles.length, model: t.draft.model },
        approved: t.approved && { versionKey: t.approved.versionKey, approvedBy: t.approved.approvedBy, approvedAt: t.approved.approvedAt, articles: t.approved.articles.length },
      })),
    });
  });

  router.get('/templates/:lawId', authorize(...ALL_ROLES), (req, res) => {
    const kind = req.query.kind === 'approved' ? 'approved' : 'draft';
    const t = readTemplate(String(req.params.lawId), kind);
    if (!t) {
      res.status(404).json({ message: '템플릿이 없습니다.' });
      return;
    }
    res.json(t);
  });

  router.post('/templates/generate', authorize(...COMPLIANCE_ROLES), async (req, res) => {
    if (!apiKeyPresent() || !getRuntimeLlmSettings().enabled) {
      res.status(409).json({ message: 'Claude API 키(ANTHROPIC_API_KEY)가 없거나 LLM 기능이 꺼져 있습니다.' });
      return;
    }
    const requested = Array.isArray(req.body?.lawIds) ? (req.body.lawIds as unknown[]).map(String) : null;
    const lawIds = requested ?? store.getLawBaselines().map((b) => b.lawId);
    const results = [];
    for (const lawId of lawIds) {
      const r = await generateLawTemplate(store, lawId);
      results.push({ lawId, modelCalls: r.modelCalls, reusedArticles: r.reusedArticles, generatedArticles: r.generatedArticles, errors: r.errors });
    }
    store.addAuditLog(actorName(req), 'LAW_TEMPLATE_GENERATED', lawIds.join(','), JSON.stringify(results.map((r) => [r.lawId, r.generatedArticles, r.reusedArticles])));
    res.json({ results });
  });

  router.post('/templates/:lawId/approve', authorize(...COMPLIANCE_ROLES), (req, res) => {
    const t = approveTemplate(String(req.params.lawId), actorName(req));
    if (!t) {
      res.status(404).json({ message: '승인할 템플릿 초안이 없습니다.' });
      return;
    }
    store.addAuditLog(actorName(req), 'LAW_TEMPLATE_APPROVED', t.lawId, t.versionKey);
    res.json(t);
  });

  // 회사별 점검 체크리스트: 승인된 템플릿에 규칙 엔진 판정을 채운다(LLM 호출 없음)
  router.get('/checklist', authorize(...AUDIT_READ_ROLES), (req, res) => {
    const run = store.getLatestEvaluationRun();
    if (!run) {
      res.status(404).json({ message: '먼저 평가를 실행하세요.' });
      return;
    }
    const includeDraft = req.query.includeDraft === 'true';
    const templates = listTemplates()
      .map((t) => t.approved ?? (includeDraft ? t.draft : null))
      .filter((t): t is NonNullable<typeof t> => !!t);
    if (templates.length === 0) {
      res.status(404).json({ message: '승인된 법령 점검 템플릿이 없습니다. 템플릿을 생성·승인하세요.' });
      return;
    }
    const checklist = fillTemplates(templates, run, new Date(), buildProvenance(store, run));
    if (String(req.query.format ?? 'json') === 'md') {
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="AuditPulse-checklist-${run.id}.md"`);
      res.send(checklistToMarkdown(checklist, run.companyName));
      return;
    }
    res.json(checklist);
  });

  router.get('/analysis/reports', authorize(...ALL_ROLES), (req, res) => {
    res.json({ reports: store.listAnalysisReports(20) });
  });

  router.get('/analysis/reports/:id', authorize(...ALL_ROLES), (req, res) => {
    const report = store.getAnalysisReport(String(req.params.id));
    if (!report) {
      res.status(404).json({ message: '분석 리포트를 찾을 수 없습니다.' });
      return;
    }
    if (String(req.query.format ?? 'json') === 'md') {
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="AuditPulse-law-gap-${report.id}.md"`);
      res.send(lawGapReportToMarkdown(report));
      return;
    }
    res.json(report);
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
      const result = await runLawSync(store, { simulate, actor: actorName(req) });
      if (result.detectedChanges > 0) {
        void notifier
          .dispatch({
            eventType: 'LAW_AMENDMENT',
            title: `법령 개정 감지 (${result.detectedChanges}건)`,
            summary: result.message,
            details: result.generatedProposals?.map((p) => `${p.lawName} ${p.changedArticle}: ${p.changeSummary}`) ?? [],
            dedupKey: `law-sync:${result.syncedAt.slice(0, 13)}`,
          })
          .catch(() => {});
      }
      res.json(result);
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

  // 데이터 인벤토리: 운영 시스템 목록과 연동(수집기) 추천. 인벤토리는 이 서버 안에서만 쓰이며 외부로 전송하지 않는다.
  router.get('/inventory', authorize(...ALL_ROLES), (req, res) => {
    res.json({ systems: store.listInventory(), types: SYSTEM_TYPES, environments: ENVIRONMENTS });
  });

  router.get('/inventory/recommendations', authorize(...ALL_ROLES), (req, res) => {
    res.json(recommendInventory(store.listInventory(), store.listAgents(), store.getLatestEvaluationRun()));
  });

  const saveInventory = (req: express.Request, res: express.Response, id?: string) => {
    const parsed = validateInventoryInput(req.body);
    if (!parsed.ok) {
      res.status(400).json({ message: parsed.message });
      return;
    }
    try {
      const saved = store.saveInventorySystem(parsed.value, id);
      if (!saved) {
        res.status(404).json({ message: '시스템을 찾을 수 없습니다.' });
        return;
      }
      store.addAuditLog(actorName(req), id ? 'INVENTORY_UPDATED' : 'INVENTORY_ADDED', saved.id, `${saved.name} (${saved.type}, ${saved.environment})`);
      res.status(id ? 200 : 201).json(saved);
    } catch {
      res.status(409).json({ message: '같은 이름의 시스템이 이미 있습니다.' });
    }
  };
  router.post('/inventory', authorize(...WRITE_POSTURE_ROLES), (req, res) => saveInventory(req, res));
  router.put('/inventory/:id', authorize(...WRITE_POSTURE_ROLES), (req, res) => saveInventory(req, res, String(req.params.id)));
  router.delete('/inventory/:id', authorize(...WRITE_POSTURE_ROLES), (req, res) => {
    const id = String(req.params.id);
    const before = store.listInventory().find((s) => s.id === id);
    if (!before || !store.deleteInventorySystem(id)) {
      res.status(404).json({ message: '시스템을 찾을 수 없습니다.' });
      return;
    }
    store.addAuditLog(actorName(req), 'INVENTORY_DELETED', id, before.name);
    res.json({ deleted: id });
  });

  // 16. 감사 로그 조회
  // 감사 로그 내보내기 파일(JSON Lines)의 해시 체인 검증
  router.get('/audit-logs/verify', authorize(...AUDIT_READ_ROLES), (req, res) => {
    const info = store.getAuditExportInfo();
    if (info.mode !== 'file') {
      res.json({ mode: info.mode, checked: false, message: '파일 내보내기가 켜져 있지 않아 검증할 수 없습니다(AUDIT_LOG_EXPORT=file).' });
      return;
    }
    try {
      const result = verifyAuditExport(info.file);
      const dbLast = store.getLastAuditLogId();
      // 체인이 온전해도 끝부분이 잘렸을 수 있으므로 DB의 마지막 로그와 대조한다
      if (result.ok && (result.lastId ?? 0) < dbLast) {
        res.json({ mode: info.mode, file: info.file, checked: true, ...result, ok: false, reason: `DB의 마지막 감사 로그(id ${dbLast})가 파일에 없음(끝부분 삭제 또는 내보내기 중단 기간)` });
        return;
      }
      res.json({ mode: info.mode, file: info.file, checked: true, ...result });
    } catch {
      res.json({ mode: info.mode, file: info.file, checked: false, message: '내보내기 파일이 아직 없습니다.' });
    }
  });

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

  // 18. 개선 과제 (Action Items, FR-EVL-006)
  router.get('/actions', authorize(...ALL_ROLES), (_req, res) => {
    const latest = store.getLatestEvaluationRun();
    if (latest && store.listActionItems().length === 0) {
      syncActionItemsFromEvaluation(store, latest);
    }
    res.json(sortAndSummarizeActionItems(store.listActionItems()));
  });

  router.post('/actions/sync', authorize(...COMPLIANCE_ROLES), (req, res) => {
    const latest = store.getLatestEvaluationRun();
    if (!latest) {
      res.status(404).json({ message: '동기화할 최신 평가 결과가 없습니다.' });
      return;
    }
    const syncResult = syncActionItemsFromEvaluation(store, latest);
    store.addAuditLog(
      actorName(req),
      'ACTION_ITEMS_SYNCED',
      latest.id,
      `생성=${syncResult.created}, 재오픈=${syncResult.reopened}, 자동해소=${syncResult.autoResolved}`,
    );
    res.json({ syncResult, ...sortAndSummarizeActionItems(store.listActionItems()) });
  });

  router.patch('/actions/:id', authorize(...WRITE_POSTURE_ROLES), (req, res) => {
    const item = store.getActionItemById(String(req.params.id));
    if (!item) {
      res.status(404).json({ message: '개선 과제를 찾을 수 없습니다.' });
      return;
    }
    const body = (req.body ?? {}) as {
      status?: ActionItemStatus;
      assignee?: string;
      dueDate?: string;
      note?: string;
    };
    const allowedStatuses = new Set<ActionItemStatus>(['OPEN', 'IN_PROGRESS', 'RESOLVED']);
    if (body.status && !allowedStatuses.has(body.status)) {
      res.status(400).json({ message: 'status는 OPEN, IN_PROGRESS, RESOLVED 중 하나여야 합니다.' });
      return;
    }
    if (body.dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(body.dueDate)) {
      res.status(400).json({ message: 'dueDate는 YYYY-MM-DD 형식이어야 합니다.' });
      return;
    }

    const now = new Date().toISOString();
    const nextStatus = body.status ?? item.status;
    const updated = {
      ...item,
      status: nextStatus,
      assignee: typeof body.assignee === 'string' ? body.assignee.trim().slice(0, 80) : item.assignee,
      dueDate: body.dueDate ?? item.dueDate,
      note: typeof body.note === 'string' ? body.note.slice(0, 500) : item.note,
      updatedAt: now,
      resolvedAt: nextStatus === 'RESOLVED' ? (item.resolvedAt ?? now) : null,
    };
    store.upsertActionItem(updated);
    store.addAuditLog(
      actorName(req),
      'ACTION_ITEM_UPDATED',
      updated.id,
      `rule=${updated.ruleId}, status=${updated.status}, assignee=${updated.assignee}, due=${updated.dueDate}`,
    );
    res.json({ item: updated, ...sortAndSummarizeActionItems(store.listActionItems()) });
  });

  // 19. 외부 알림(Slack / Webhook) 및 정기 리포트 발송 설정·이력 (FR-INP-007, FR-RPT-005)
  router.get('/notifications/settings', authorize(...ALL_ROLES), (req, res) => {
    const settings = loadNotificationSettings(store);
    const isAdmin = req.actor?.role === 'SYSTEM_ADMIN' || req.actor?.role === 'COMPLIANCE_ADMIN';
    res.json({
      ...settings,
      webhookUrl: isAdmin ? settings.webhookUrl : maskWebhookUrl(settings.webhookUrl),
      webhookConfigured: Boolean(settings.webhookUrl),
    });
  });

  router.put('/notifications/settings', authorize(...COMPLIANCE_ROLES), (req, res) => {
    try {
      const saved = saveNotificationSettings(store, (req.body ?? {}) as Partial<NotificationSettings>);
      store.addAuditLog(
        actorName(req),
        'NOTIFICATION_SETTINGS_UPDATED',
        saved.channelType,
        `enabled=${saved.enabled}, scheduledHours=${saved.scheduledReportIntervalHours}, url=${maskWebhookUrl(saved.webhookUrl) || '미설정'}`,
      );
      res.json({ ...saved, webhookConfigured: Boolean(saved.webhookUrl) });
    } catch (err) {
      res.status(400).json({ message: (err as Error).message });
    }
  });

  router.get('/notifications/history', authorize(...ALL_ROLES), (_req, res) => {
    res.json({ deliveries: store.listNotificationDeliveries(50) });
  });

  router.post('/notifications/test', authorize(...COMPLIANCE_ROLES), async (req, res) => {
    const record = await notifier.dispatch({
      eventType: 'TEST',
      title: 'AuditPulse 알림 채널 연결 테스트',
      summary: `${actorName(req)}님이 요청한 테스트 알림입니다. 개인정보 원문 없이 컴플라이언스 요약만 전송됩니다.`,
      details: ['채널 상태 정상 확인', `규칙셋 버전: ${store.getMeta('ruleset_version', '2026.3.0')}`],
      force: true,
    });
    store.addAuditLog(actorName(req), 'NOTIFICATION_TEST_SENT', record?.id ?? '-', `status=${record?.status ?? 'SKIPPED'}`);
    res.json({ delivery: record });
  });

  router.post('/notifications/send-report', authorize(...COMPLIANCE_ROLES), async (req, res) => {
    const latest = store.getLatestEvaluationRun();
    if (!latest) {
      res.status(404).json({ message: '발송할 최신 평가 결과가 없습니다.' });
      return;
    }
    const record = await notifier.sendEvaluationSummaryReport(latest, true);
    store.addAuditLog(actorName(req), 'SCHEDULED_REPORT_SENT', latest.id, `status=${record?.status ?? 'SKIPPED'}`);
    res.json({ delivery: record });
  });

  return router;
}
