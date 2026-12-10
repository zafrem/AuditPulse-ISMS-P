export type FactValueType = 'boolean' | 'enum' | 'integer' | 'number' | 'date' | 'multi_select';

export type FactCategory = 'company_profile' | 'technical' | 'administrative';

export type InputSource =
  | 'WEB_FORM'
  | 'CONFIG_FILE_UPLOAD'
  | 'CONNECTOR_AWS'
  | 'CONNECTOR_CLOUD_MOCK'
  | 'AGENT_GRPC'
  | 'DEFAULT';

export interface FactFieldOption {
  value: string;
  label: string;
}

export interface FactFieldDefinition {
  key: string;
  category: FactCategory;
  section: string;
  label: string;
  description: string;
  type: FactValueType;
  required: boolean;
  unit?: string;
  min?: number;
  max?: number;
  options?: FactFieldOption[];
  defaultValue: boolean | string | number | string[] | null;
  requiresEvidence?: boolean;
  defaultRenewalDays?: number;
  visibleWhen?: ConditionClause[];
}

export interface FactEntry {
  value: boolean | string | number | string[] | null;
  source: InputSource;
  collectedAt: string;
}

export interface EvidenceRecord {
  id: string;
  factKey: string;
  fileName: string;
  documentType: string;
  approvedDate: string; // YYYY-MM-DD
  renewalCycleDays: number;
  owner: string;
  sha256: string;
  uploadedAt: string;
  storedPath?: string;
}

export interface PostureSnapshot {
  id: string;
  companyName: string;
  createdAt: string;
  updatedAt: string;
  facts: Record<string, FactEntry>;
  evidences: Record<string, EvidenceRecord>;
}

export type RuleOperator =
  | '=='
  | '!='
  | '>='
  | '<='
  | '>'
  | '<'
  | 'in'
  | 'contains_all'
  | 'contains_any'
  | 'date_within_days';

export interface ConditionClause {
  fact: string;
  op: RuleOperator;
  value: boolean | string | number | string[];
}

export interface ConditionGroup {
  all?: ConditionClause[];
  any?: ConditionClause[];
}

export type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export type IsmspDomain =
  | '1. 관리체계 수립 및 운영'
  | '2. 보호대책 요구사항'
  | '3. 개인정보 처리단계별 요구사항';

export interface LawReference {
  lawId: string;
  lawName: string;
  article: string;
  effectiveDate: string;
  summary: string;
}

export interface EvidenceRequirement {
  factKey: string;
  maxAgeDays: number;
  warnBeforeDays: number;
  description: string;
}

export interface EvaluationRule {
  ruleId: string;
  version: string;
  status: 'ACTIVE' | 'DRAFT' | 'ARCHIVED';
  domain: IsmspDomain;
  ismspControlCode: string;
  ismspControlName: string;
  title: string;
  severity: Severity;
  lawReferences: LawReference[];
  applicability?: ConditionGroup;
  evaluation: ConditionGroup;
  evidenceRequirement?: EvidenceRequirement;
  remediation: {
    title: string;
    action: string;
  };
}

export type EvaluationStatus = 'PASS' | 'WARN' | 'PARTIAL' | 'FAIL' | 'N/A';

export interface RuleEvaluationItem {
  ruleId: string;
  ruleVersion: string;
  domain: IsmspDomain;
  ismspControlCode: string;
  ismspControlName: string;
  title: string;
  severity: Severity;
  status: EvaluationStatus;
  reason: string;
  observedFacts: Record<string, { value: unknown; source: InputSource }>;
  evidenceStatus?: {
    attached: boolean;
    fileName?: string;
    approvedDate?: string;
    expiresDate?: string;
    daysRemaining?: number;
    sha256?: string;
  };
  lawReferences: LawReference[];
  remediation: {
    title: string;
    action: string;
  };
}

export interface DomainSummary {
  domain: IsmspDomain;
  total: number;
  applicable: number;
  pass: number;
  warn: number;
  partial: number;
  fail: number;
  na: number;
  complianceRate: number;
}

export interface EvaluationSummary {
  totalRules: number;
  applicableRules: number;
  passCount: number;
  warnCount: number;
  partialCount: number;
  failCount: number;
  naCount: number;
  complianceRate: number;
  previousComplianceRate: number | null;
  deltaRate: number | null;
  criticalFailCount: number;
  highFailCount: number;
  domainSummaries: DomainSummary[];
}

export interface EvaluationRun {
  id: string;
  trigger: 'MANUAL' | 'POSTURE_UPDATE' | 'RULE_APPROVED' | 'SCHEDULED' | 'INITIAL';
  executedAt: string;
  companyName: string;
  postureSnapshotId: string;
  rulesetVersion: string;
  lawBaselineVersion: string;
  summary: EvaluationSummary;
  results: RuleEvaluationItem[];
}

export interface LawBaseline {
  lawId: string;
  lawName: string;
  mstCode: string;
  currentVersion: string;
  effectiveDate: string;
  lastSyncedAt: string;
  sourceMode: 'OPEN_API' | 'LOCAL_MARKDOWN' | 'BUILTIN_BASELINE';
  keyArticlesCount: number;
  markdownFile?: string;
}

export interface RuleDraftProposal {
  id: string;
  createdAt: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  lawName: string;
  changedArticle: string;
  changeSummary: string;
  diffBefore: string;
  diffAfter: string;
  generatedBy: 'OPENAI_LLM' | 'RULE_DIFF_ENGINE';
  proposedRule: EvaluationRule;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewNote?: string;
}

export interface AuditLogEntry {
  id: number;
  timestamp: string;
  actor: string;
  action: string;
  target: string;
  detail: string;
}

export interface SchedulerStatus {
  enabled: boolean;
  intervalSeconds: number;
  lastRunAt: string | null;
  nextRunAt: string | null;
  totalRuns: number;
  lawApiConfigured: boolean;
  llmConfigured: boolean;
  grpcPort?: number;
}

export interface AgentCollectorHealth {
  collectorName: string;
  state: string;
  lastCollectedAt: string;
  errorCode: string;
}

export interface AgentNodeRecord {
  agentId: string;
  hostIdentifier: string;
  displayName: string;
  agentType: string;
  networkZone: string;
  agentVersion: string;
  osName: string;
  osVersion: string;
  capabilities: string[];
  labels: Record<string, string>;
  sessionToken: string;
  healthState: string;
  registeredAt: string;
  lastHeartbeatAt: string;
  lastReportAt: string | null;
  uptimeSeconds: number;
  collectors: AgentCollectorHealth[];
}

export interface AgentFactObservationRecord {
  agentId: string;
  displayName: string;
  hostIdentifier: string;
  networkZone: string;
  factKey: string;
  collectorName: string;
  targetResource: string;
  collectedAt: string;
  evidenceSha256: string;
  value: boolean | string | number | string[];
}

export interface AgentReportSummary {
  reportId: string;
  agentId: string;
  displayName: string;
  reportedAt: string;
  acceptedCount: number;
  rejectedCount: number;
  evaluationRunId: string | null;
}

export type AggregationMode = 'AND' | 'MIN' | 'MAX' | 'LOWEST_TIER' | 'INTERSECTION' | 'LATEST';

export interface AggregatedFactSummary {
  factKey: string;
  aggregationMode: AggregationMode;
  aggregatedValue: boolean | string | number | string[];
  contributingCount: number;
  weakestAgents: Array<{
    agentId: string;
    displayName: string;
    hostIdentifier: string;
    networkZone: string;
    targetResource: string;
    value: boolean | string | number | string[];
    collectedAt: string;
    evidenceSha256: string;
  }>;
  allAgents: Array<{
    agentId: string;
    displayName: string;
    hostIdentifier: string;
    value: boolean | string | number | string[];
    collectedAt: string;
  }>;
}

export interface QueuedAgentCommand {
  commandId: string;
  agentId: string;
  type: string;
  issuedAt: string;
  targetCollectors: string[];
  delivered: boolean;
}
