import type {
  AgentsOverviewResponse,
  AuditLogEntry,
  EvaluationHistoryItem,
  EvaluationRule,
  EvaluationRun,
  FactFieldDefinition,
  LawBaseline,
  PostureSnapshot,
  RuleDraftProposal,
  SchedulerStatus,
} from './types';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let msg = `요청 실패 (${res.status})`;
    try {
      const data = (await res.json()) as { message?: string; errors?: Array<{ key: string; message: string }> };
      if (data.errors?.length) {
        msg = `${data.message ?? msg}: ${data.errors.map((e) => e.message).join(', ')}`;
      } else if (data.message) {
        msg = data.message;
      }
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

export const api = {
  getSchema: () => request<{ schemaVersion: string; fields: FactFieldDefinition[] }>('/api/v1/schema'),
  getPosture: () => request<PostureSnapshot>('/api/v1/posture'),
  updatePosture: (companyName: string, facts: Record<string, unknown>) =>
    request<{ posture: PostureSnapshot; evaluation: EvaluationRun }>('/api/v1/posture', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ companyName, facts }),
    }),
  importConfigText: (content: string, format: 'json' | 'yaml') =>
    request<{ mappedCount: number; warnings: string[]; posture: PostureSnapshot; evaluation: EvaluationRun }>(
      '/api/v1/posture/import',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, format }),
      },
    ),
  importConfigFile: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<{ mappedCount: number; warnings: string[]; posture: PostureSnapshot; evaluation: EvaluationRun }>(
      '/api/v1/posture/import',
      { method: 'POST', body: form },
    );
  },
  runCloudConnector: () =>
    request<{ mappedCount: number; posture: PostureSnapshot; evaluation: EvaluationRun }>(
      '/api/v1/posture/connector/cloud',
      { method: 'POST' },
    ),
  uploadEvidence: (payload: {
    factKey: string;
    approvedDate: string;
    renewalCycleDays: number;
    owner: string;
    documentType: string;
    file?: File | null;
    fileName?: string;
  }) => {
    const form = new FormData();
    form.append('factKey', payload.factKey);
    form.append('approvedDate', payload.approvedDate);
    form.append('renewalCycleDays', String(payload.renewalCycleDays));
    form.append('owner', payload.owner);
    form.append('documentType', payload.documentType);
    if (payload.file) form.append('file', payload.file);
    if (payload.fileName) form.append('fileName', payload.fileName);
    return request<{ posture: PostureSnapshot; evaluation: EvaluationRun }>('/api/v1/posture/evidence', {
      method: 'POST',
      body: form,
    });
  },
  getEvaluations: () =>
    request<{ latest: EvaluationRun | null; history: EvaluationHistoryItem[] }>('/api/v1/evaluations'),
  getEvaluationById: (id: string) => request<EvaluationRun>(`/api/v1/evaluations/${id}`),
  runEvaluationNow: () => request<EvaluationRun>('/api/v1/evaluations/run', { method: 'POST' }),
  getLaws: () =>
    request<{
      rulesetVersion: string;
      lawBaselineVersion: string;
      baselines: LawBaseline[];
      rules: EvaluationRule[];
      proposals: RuleDraftProposal[];
    }>('/api/v1/laws'),
  getLawMarkdown: (lawId: string) => request<{ fileName: string; content: string }>(`/api/v1/laws/${lawId}/markdown`),
  syncLaws: (simulate: boolean) =>
    request<{ message: string; detectedChanges: number }>(`/api/v1/laws/sync?simulate=${simulate}`, {
      method: 'POST',
    }),
  dryRunProposal: (id: string) =>
    request<{
      currentComplianceRate: number | null;
      projectedComplianceRate: number;
      deltaRate: number | null;
      beforeStatus: string | null;
      projectedStatus: string | null;
      projectedReason: string;
    }>(`/api/v1/laws/proposals/${id}/dry-run`, { method: 'POST' }),
  approveProposal: (id: string, note: string) =>
    request<{ evaluation: EvaluationRun }>(`/api/v1/laws/proposals/${id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note }),
    }),
  rejectProposal: (id: string, note: string) =>
    request(`/api/v1/laws/proposals/${id}/reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note }),
    }),
  getScheduler: () => request<SchedulerStatus>('/api/v1/scheduler'),
  updateScheduler: (payload: { enabled?: boolean; intervalSeconds?: number }) =>
    request<SchedulerStatus>('/api/v1/scheduler', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  getAuditLogs: () => request<{ logs: AuditLogEntry[] }>('/api/v1/audit-logs'),
  getAgents: () => request<AgentsOverviewResponse>('/api/v1/agents'),
  triggerAgentCollectNow: (agentId: string) =>
    request<{ command: { commandId: string; delivered: boolean } }>(`/api/v1/agents/${agentId}/collect-now`, {
      method: 'POST',
    }),
  getSample: (name: 'aws-json' | 'infra-yaml') =>
    request<{ fileName: string; format: 'json' | 'yaml'; content: string }>(`/api/v1/samples/${name}`),
  getReportUrl: (evalId: string, format: 'pdf' | 'xlsx' | 'csv' | 'json' | 'md') =>
    `/api/v1/reports/${evalId}?format=${format}`,
};
