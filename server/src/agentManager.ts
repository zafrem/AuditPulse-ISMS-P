import crypto from 'node:crypto';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import fs from 'node:fs';
import { PROTO_PATH } from './paths.js';
import { isProduction, safeEqual } from './auth.js';
import { FACT_SCHEMA, validateFactValue } from './engine/schema.js';
import { aggregateAgentFacts } from './engine/aggregator.js';
import { mergeFacts } from './engine/merge.js';
import type { AuditPulseStore } from './db.js';
import type { ContinuousMonitor } from './scheduler.js';
import type { NotificationDispatcher } from './engine/notifications.js';
import type {
  AgentCollectorHealth,
  AgentFactObservationRecord,
  AgentNodeRecord,
  AggregatedFactSummary,
  QueuedAgentCommand,
} from './types.js';

const DEV_ENROLLMENT_TOKEN = 'auditpulse-dev-token';
export const DEFAULT_ENROLLMENT_TOKEN = process.env.AGENT_ENROLLMENT_TOKEN?.trim() || DEV_ENROLLMENT_TOKEN;
export const DEFAULT_POLICY_VERSION = 'policy-2026.1';
const HEARTBEAT_INTERVAL_SEC = 30;
const COLLECT_INTERVAL_SEC = 120;

interface ProtoFactObservation {
  fact_key: string;
  collector_name: string;
  target_resource: string;
  collected_at: string;
  evidence_sha256: string;
  typed_value?: 'bool_val' | 'int_val' | 'double_val' | 'enum_val' | 'list_val' | 'date_val';
  bool_val?: boolean;
  int_val?: number;
  double_val?: number;
  enum_val?: string;
  list_val?: { values?: string[] };
  date_val?: string;
}

interface ProtoRegisterRequest {
  enrollment_token: string;
  host_identifier: string;
  display_name: string;
  agent_type: string;
  network_zone: string;
  agent_version: string;
  os_name: string;
  os_version: string;
  capabilities: string[];
  labels: Record<string, string>;
}

interface ProtoHeartbeatRequest {
  agent_id: string;
  agent_version: string;
  health_state: string;
  active_policy_version: string;
  timestamp: string;
  collectors: Array<{
    collector_name: string;
    state: string;
    last_collected_at: string;
    error_code: string;
  }>;
  uptime_seconds: number;
}

interface ProtoReportFactsRequest {
  report_id: string;
  agent_id: string;
  policy_version: string;
  reported_at: string;
  command_id: string;
  observations: ProtoFactObservation[];
}

function extractTypedValue(obs: ProtoFactObservation): { ok: true; value: boolean | string | number | string[] } | { ok: false } {
  switch (obs.typed_value) {
    case 'bool_val':
      return { ok: true, value: Boolean(obs.bool_val) };
    case 'int_val':
      return { ok: true, value: Number(obs.int_val) };
    case 'double_val':
      return { ok: true, value: Number(obs.double_val) };
    case 'enum_val':
      return { ok: true, value: String(obs.enum_val ?? '') };
    case 'list_val':
      return { ok: true, value: Array.isArray(obs.list_val?.values) ? obs.list_val.values : [] };
    case 'date_val':
      return { ok: true, value: String(obs.date_val ?? '') };
    default:
      return { ok: false };
  }
}

export class AgentManagerCore {
  private readonly activeStreams = new Map<string, grpc.ServerDuplexStream<unknown, unknown>>();
  private grpcServer: grpc.Server | null = null;
  public boundPort: number | null = null;

  constructor(
    private readonly store: AuditPulseStore,
    private readonly monitor: ContinuousMonitor,
    private readonly enrollmentToken = DEFAULT_ENROLLMENT_TOKEN,
    private readonly notifier?: NotificationDispatcher,
  ) {
    if (isProduction() && (enrollmentToken === DEV_ENROLLMENT_TOKEN || enrollmentToken.length < 16)) {
      throw new Error('운영 환경에서는 AGENT_ENROLLMENT_TOKEN을 기본값이 아닌 16자 이상의 값으로 설정해야 합니다.');
    }
  }

  public buildPolicy(capabilities: string[]) {
    const allAllowedKeys = FACT_SCHEMA.map((f) => f.key);
    return {
      policy_version: DEFAULT_POLICY_VERSION,
      heartbeat_interval_seconds: HEARTBEAT_INTERVAL_SEC,
      default_collect_interval_seconds: COLLECT_INTERVAL_SEC,
      collectors: (capabilities.length > 0 ? capabilities : ['default']).map((c) => ({
        collector_name: c,
        enabled: true,
        interval_seconds: COLLECT_INTERVAL_SEC,
        allowed_fact_keys: allAllowedKeys,
      })),
    };
  }

  public handleRegisterAgent(req: ProtoRegisterRequest) {
    if (!req.enrollment_token || !safeEqual(req.enrollment_token, this.enrollmentToken)) {
      throw Object.assign(new Error('유효하지 않은 Enrollment Token입니다.'), {
        code: grpc.status.UNAUTHENTICATED,
      });
    }
    if (!req.host_identifier) {
      throw Object.assign(new Error('host_identifier는 필수입니다.'), {
        code: grpc.status.INVALID_ARGUMENT,
      });
    }

    const now = new Date().toISOString();
    const existing = this.store.getAgentByHost(req.host_identifier);
    const agentId = existing?.agentId ?? `agt-${crypto.randomBytes(4).toString('hex')}`;
    const sessionToken = crypto.randomBytes(24).toString('hex');
    const tokenExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    const record: AgentNodeRecord = {
      agentId,
      hostIdentifier: req.host_identifier,
      displayName: req.display_name || req.host_identifier,
      agentType: req.agent_type || 'AGENT_TYPE_UNSPECIFIED',
      networkZone: req.network_zone || 'NETWORK_ZONE_UNSPECIFIED',
      agentVersion: req.agent_version || '0.1.0',
      osName: req.os_name || 'unknown',
      osVersion: req.os_version || '',
      capabilities: req.capabilities ?? [],
      labels: req.labels ?? {},
      sessionToken,
      tokenExpiresAt,
      healthState: 'AGENT_HEALTH_STATE_ONLINE',
      registeredAt: existing?.registeredAt ?? now,
      lastHeartbeatAt: now,
      lastReportAt: existing?.lastReportAt ?? null,
      uptimeSeconds: existing?.uptimeSeconds ?? 0,
      collectors: existing?.collectors ?? [],
    };

    this.store.upsertAgent(record);
    this.store.addAuditLog(
      `AGENT:${record.displayName}`,
      'AGENT_REGISTERED',
      agentId,
      `host=${record.hostIdentifier}, type=${record.agentType}, zone=${record.networkZone}`,
    );

    return {
      agent_id: agentId,
      agent_session_token: sessionToken,
      token_expires_at: tokenExpiresAt,
      initial_policy: this.buildPolicy(record.capabilities),
    };
  }

  public handleHeartbeat(req: ProtoHeartbeatRequest, authToken?: string) {
    const agent = this.authenticateAgent(req.agent_id, authToken);
    const now = new Date().toISOString();

    const collectors: AgentCollectorHealth[] = (req.collectors ?? []).map((c) => ({
      collectorName: c.collector_name,
      state: c.state,
      lastCollectedAt: c.last_collected_at,
      errorCode: c.error_code,
    }));

    const updated: AgentNodeRecord = {
      ...agent,
      agentVersion: req.agent_version || agent.agentVersion,
      healthState: req.health_state || 'AGENT_HEALTH_STATE_ONLINE',
      lastHeartbeatAt: now,
      uptimeSeconds: Number(req.uptime_seconds ?? agent.uptimeSeconds),
      collectors,
    };
    this.store.upsertAgent(updated);

    const pendingCommands = this.store.popPendingCommands(agent.agentId).map((cmd) => ({
      command_id: cmd.commandId,
      type: cmd.type,
      issued_at: cmd.issuedAt,
      target_collectors: cmd.targetCollectors,
    }));

    return {
      server_time: now,
      next_heartbeat_seconds: HEARTBEAT_INTERVAL_SEC,
      latest_policy_version: DEFAULT_POLICY_VERSION,
      commands: pendingCommands,
    };
  }

  public handleGetCollectionPolicy(agentId: string, authToken?: string) {
    const agent = this.authenticateAgent(agentId, authToken);
    return this.buildPolicy(agent.capabilities);
  }

  public handleReportFacts(req: ProtoReportFactsRequest, authToken?: string) {
    const agent = this.authenticateAgent(req.agent_id, authToken);
    const reportId = req.report_id || `rep-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;

    // 멱등성 보장: 이미 처리된 report_id는 중복 적용하지 않음
    if (this.store.hasAgentReport(reportId)) {
      return {
        report_id: reportId,
        accepted_count: 0,
        rejected_count: 0,
        rejections: [],
        evaluation_triggered: false,
        evaluation_run_id: '',
      };
    }

    const now = new Date().toISOString();
    let acceptedCount = 0;
    const rejections: Array<{ fact_key: string; code: string; detail: string }> = [];

    for (const obs of req.observations ?? []) {
      const extracted = extractTypedValue(obs);
      if (!extracted.ok) {
        rejections.push({
          fact_key: obs.fact_key,
          code: 'FACT_REJECTION_CODE_TYPE_MISMATCH',
          detail: 'Protobuf oneof typed_value가 비어 있습니다.',
        });
        continue;
      }

      const validation = validateFactValue(obs.fact_key, extracted.value);
      if (!validation.valid) {
        rejections.push({
          fact_key: obs.fact_key,
          code: validation.error.includes('정의되지 않은')
            ? 'FACT_REJECTION_CODE_UNKNOWN_KEY'
            : 'FACT_REJECTION_CODE_TYPE_MISMATCH',
          detail: validation.error,
        });
        continue;
      }

      const record: AgentFactObservationRecord = {
        agentId: agent.agentId,
        displayName: agent.displayName,
        hostIdentifier: agent.hostIdentifier,
        networkZone: agent.networkZone,
        factKey: obs.fact_key,
        collectorName: obs.collector_name || 'agent',
        targetResource: obs.target_resource || agent.hostIdentifier,
        collectedAt: obs.collected_at || now,
        evidenceSha256: obs.evidence_sha256 || '',
        value: validation.normalized as boolean | string | number | string[],
      };

      this.store.upsertAgentFactObservation(record);
      acceptedCount += 1;
    }

    // 에이전트 상태 갱신
    this.store.upsertAgent({
      ...agent,
      // 에이전트가 보고한 DEGRADED 상태는 유지하고, OFFLINE이었던 경우만 복귀시킨다.
      healthState:
        agent.healthState === 'AGENT_HEALTH_STATE_OFFLINE' ? 'AGENT_HEALTH_STATE_ONLINE' : agent.healthState,
      lastHeartbeatAt: now,
      lastReportAt: now,
    });

    let evaluationRunId = '';
    if (acceptedCount > 0) {
      // 모든 에이전트 관측값을 보수적으로 집계(Worst-Case Aggregation)하여 중앙 Posture 스냅샷 갱신
      const allObservations = this.store.listAllAgentFactObservations();
      const { factUpdates } = aggregateAgentFacts(allObservations);

      const currentPosture = this.store.getCurrentPosture();
      const nextPosture = {
        ...currentPosture,
        id: `posture-agt-${Date.now()}`,
        updatedAt: now,
        // 자동 수집값 우선. 단, 사유 코드와 함께 설정된 유효한 수동 오버라이드는 유지한다.
        facts: mergeFacts(currentPosture.facts, factUpdates, { actor: `AGENT:${agent.displayName}` }).facts,
      };
      this.store.savePostureSnapshot(nextPosture);

      const evalRun = this.monitor.executeEvaluation('POSTURE_UPDATE', `AGENT:${agent.displayName}`);
      evaluationRunId = evalRun.id;
    }

    this.store.saveAgentReport({
      reportId,
      agentId: agent.agentId,
      displayName: agent.displayName,
      reportedAt: req.reported_at || now,
      acceptedCount,
      rejectedCount: rejections.length,
      evaluationRunId: evaluationRunId || null,
    });

    this.store.addAuditLog(
      `AGENT:${agent.displayName}`,
      'AGENT_FACTS_REPORTED',
      reportId,
      `수용=${acceptedCount}건, 거부=${rejections.length}건, 평가ID=${evaluationRunId || '-'}`,
    );

    return {
      report_id: reportId,
      accepted_count: acceptedCount,
      rejected_count: rejections.length,
      rejections,
      evaluation_triggered: acceptedCount > 0,
      evaluation_run_id: evaluationRunId,
    };
  }

  public queueCollectNow(agentId: string, actor = 'Compliance Admin'): QueuedAgentCommand {
    const agent = this.store.getAgentById(agentId);
    if (!agent) {
      throw new Error(`에이전트를 찾을 수 없습니다: ${agentId}`);
    }

    const cmd: QueuedAgentCommand = {
      commandId: `cmd-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      agentId,
      type: 'COMMAND_TYPE_COLLECT_NOW',
      issuedAt: new Date().toISOString(),
      targetCollectors: [],
      delivered: false,
    };

    const liveStream = this.activeStreams.get(agentId);
    if (liveStream && !liveStream.destroyed) {
      liveStream.write({
        command_id: cmd.commandId,
        type: cmd.type,
        issued_at: cmd.issuedAt,
        target_collectors: [],
      });
      cmd.delivered = true;
    }

    this.store.queueAgentCommand(cmd);
    this.store.addAuditLog(
      actor,
      'AGENT_COMMAND_ISSUED',
      agent.displayName,
      `command=${cmd.type}, immediateStream=${cmd.delivered}`,
    );
    return cmd;
  }

  public markStaleAgentsOffline(now = new Date()): number {
    const thresholdMs = HEARTBEAT_INTERVAL_SEC * 3 * 1000;
    let marked = 0;
    for (const agent of this.store.listAgents()) {
      if (agent.healthState === 'AGENT_HEALTH_STATE_OFFLINE') continue;
      const elapsed = now.getTime() - Date.parse(agent.lastHeartbeatAt);
      if (elapsed > thresholdMs) {
        this.store.upsertAgent({ ...agent, healthState: 'AGENT_HEALTH_STATE_OFFLINE' });
        this.store.addAuditLog(
          'AGENT_MANAGER',
          'AGENT_OFFLINE_DETECTED',
          agent.agentId,
          `${agent.displayName} (${agent.hostIdentifier}) 3주기 연속 Heartbeat 미응답`,
        );
        if (this.notifier) {
          void this.notifier
            .dispatch({
              eventType: 'AGENT_OFFLINE',
              title: `에이전트 오프라인 감지: ${agent.displayName}`,
              summary: `${agent.displayName} (${agent.hostIdentifier}, ${agent.networkZone})가 3주기 연속 Heartbeat에 응답하지 않았습니다.`,
              details: [`에이전트 ID: ${agent.agentId}`, `마지막 Heartbeat: ${agent.lastHeartbeatAt}`],
              dedupKey: `offline:${agent.agentId}`,
            })
            .catch(() => {});
        }
        marked += 1;
      }
    }
    return marked;
  }

  public getAggregatedFacts(): AggregatedFactSummary[] {
    return aggregateAgentFacts(this.store.listAllAgentFactObservations()).summaries;
  }

  private authenticateAgent(agentId: string, authToken?: string): AgentNodeRecord {
    const agent = this.store.getAgentById(agentId);
    if (!agent) {
      throw Object.assign(new Error(`미등록 에이전트입니다: ${agentId}`), {
        code: grpc.status.UNAUTHENTICATED,
      });
    }
    // 토큰은 필수: 누락·불일치·만료 모두 거부한다. (만료 정보가 없는 구형 레코드도 재등록 필요)
    if (!authToken || !safeEqual(authToken, agent.sessionToken)) {
      throw Object.assign(new Error('에이전트 세션 토큰이 없거나 일치하지 않습니다.'), {
        code: grpc.status.UNAUTHENTICATED,
      });
    }
    if (!agent.tokenExpiresAt || Date.parse(agent.tokenExpiresAt) <= Date.now()) {
      throw Object.assign(new Error('에이전트 세션 토큰이 만료되었습니다. 재등록이 필요합니다.'), {
        code: grpc.status.UNAUTHENTICATED,
      });
    }
    return agent;
  }

  private extractBearerToken(metadata: grpc.Metadata): string | undefined {
    const raw = metadata.get('authorization')[0];
    if (!raw) return undefined;
    const str = String(raw);
    return str.startsWith('Bearer ') ? str.slice(7).trim() : str.trim();
  }

  /**
   * GRPC_TLS_CERT / GRPC_TLS_KEY 설정 시 TLS, GRPC_TLS_CA까지 설정하면 클라이언트 인증서를 요구하는 mTLS.
   * 운영 환경에서는 평문 gRPC를 명시적(GRPC_ALLOW_INSECURE=true)으로 허용하지 않는 한 거부한다.
   */
  private buildServerCredentials(): grpc.ServerCredentials {
    const certPath = process.env.GRPC_TLS_CERT?.trim();
    const keyPath = process.env.GRPC_TLS_KEY?.trim();
    const caPath = process.env.GRPC_TLS_CA?.trim();
    if (certPath && keyPath) {
      return grpc.ServerCredentials.createSsl(
        caPath ? fs.readFileSync(caPath) : null,
        [{ cert_chain: fs.readFileSync(certPath), private_key: fs.readFileSync(keyPath) }],
        Boolean(caPath),
      );
    }
    if (isProduction() && process.env.GRPC_ALLOW_INSECURE !== 'true') {
      throw new Error('운영 환경에서는 gRPC TLS(GRPC_TLS_CERT/GRPC_TLS_KEY[/GRPC_TLS_CA])가 필요합니다.');
    }
    return grpc.ServerCredentials.createInsecure();
  }

  public async startGrpcServer(port = Number(process.env.GRPC_PORT ?? 50051)): Promise<number> {
    const packageDef = protoLoader.loadSync(PROTO_PATH, {
      keepCase: true,
      longs: Number,
      enums: String,
      defaults: true,
      oneofs: true,
    });
    const protoObj = grpc.loadPackageDefinition(packageDef) as unknown as {
      auditpulse: { agent: { v1: { AgentManager: grpc.ServiceClientConstructor } } };
    };

    const server = new grpc.Server();
    server.addService(protoObj.auditpulse.agent.v1.AgentManager.service, {
      RegisterAgent: (
        call: grpc.ServerUnaryCall<ProtoRegisterRequest, unknown>,
        callback: grpc.sendUnaryData<unknown>,
      ) => {
        try {
          callback(null, this.handleRegisterAgent(call.request));
        } catch (err) {
          const e = err as Error & { code?: number };
          callback({ code: e.code ?? grpc.status.INTERNAL, message: e.message });
        }
      },
      Heartbeat: (
        call: grpc.ServerUnaryCall<ProtoHeartbeatRequest, unknown>,
        callback: grpc.sendUnaryData<unknown>,
      ) => {
        try {
          const token = this.extractBearerToken(call.metadata);
          callback(null, this.handleHeartbeat(call.request, token));
        } catch (err) {
          const e = err as Error & { code?: number };
          callback({ code: e.code ?? grpc.status.INTERNAL, message: e.message });
        }
      },
      GetCollectionPolicy: (
        call: grpc.ServerUnaryCall<{ agent_id: string }, unknown>,
        callback: grpc.sendUnaryData<unknown>,
      ) => {
        try {
          const token = this.extractBearerToken(call.metadata);
          callback(null, this.handleGetCollectionPolicy(call.request.agent_id, token));
        } catch (err) {
          const e = err as Error & { code?: number };
          callback({ code: e.code ?? grpc.status.INTERNAL, message: e.message });
        }
      },
      ReportFacts: (
        call: grpc.ServerUnaryCall<ProtoReportFactsRequest, unknown>,
        callback: grpc.sendUnaryData<unknown>,
      ) => {
        try {
          const token = this.extractBearerToken(call.metadata);
          callback(null, this.handleReportFacts(call.request, token));
        } catch (err) {
          const e = err as Error & { code?: number };
          callback({ code: e.code ?? grpc.status.INTERNAL, message: e.message });
        }
      },
      ControlStream: (call: grpc.ServerDuplexStream<{ agent_id?: string; heartbeat?: ProtoHeartbeatRequest }, unknown>) => {
        let boundAgentId: string | null = null;
        const token = this.extractBearerToken(call.metadata);

        const rejectStream = (err: unknown) => {
          const e = err as Error & { code?: number };
          if (boundAgentId) this.activeStreams.delete(boundAgentId);
          call.destroy(Object.assign(new Error(e.message), { code: e.code ?? grpc.status.UNAUTHENTICATED }));
        };

        call.on('data', (event) => {
          try {
            if (event.agent_id && !boundAgentId) {
              // 스트림 바인딩 전에 반드시 토큰 인증 (타 에이전트 스트림 가로채기 방지)
              this.authenticateAgent(event.agent_id, token);
              boundAgentId = event.agent_id;
              this.activeStreams.set(event.agent_id, call);
            }
            if (event.heartbeat) {
              const res = this.handleHeartbeat(event.heartbeat, token);
              for (const cmd of res.commands) {
                call.write(cmd);
              }
            }
          } catch (err) {
            rejectStream(err);
          }
        });

        call.on('end', () => {
          if (boundAgentId) this.activeStreams.delete(boundAgentId);
          call.end();
        });
        call.on('error', () => {
          if (boundAgentId) this.activeStreams.delete(boundAgentId);
        });
      },
    });

    const bound = await new Promise<number>((resolve, reject) => {
      server.bindAsync(`0.0.0.0:${port}`, this.buildServerCredentials(), (err, actualPort) => {
        if (err) reject(err);
        else resolve(actualPort);
      });
    });

    this.grpcServer = server;
    this.boundPort = bound;
    return bound;
  }

  public stopGrpcServer(): void {
    if (this.grpcServer) {
      this.grpcServer.forceShutdown();
      this.grpcServer = null;
      this.boundPort = null;
    }
  }
}
