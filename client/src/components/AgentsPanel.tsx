import React, { useState } from 'react';
import { Cpu, Radio, RefreshCw, Send, Server } from 'lucide-react';
import { api } from '../api';
import type { AgentsOverviewResponse } from '../types';

interface AgentsPanelProps {
  data: AgentsOverviewResponse | null;
  onRefresh: () => Promise<void>;
}

const ZONE_LABELS: Record<string, string> = {
  NETWORK_ZONE_DMZ: 'DMZ',
  NETWORK_ZONE_INTERNAL_APP: '내부 앱망',
  NETWORK_ZONE_INTERNAL_DB: '내부 DB망',
  NETWORK_ZONE_CLOUD_VPC: '클라우드 VPC',
  NETWORK_ZONE_MANAGEMENT: '관리망',
  NETWORK_ZONE_CORP_ENDPOINT: '업무 단말',
};

const TYPE_LABELS: Record<string, string> = {
  AGENT_TYPE_CLOUD_AWS: 'Cloud (AWS)',
  AGENT_TYPE_HOST_LINUX: 'Host (Linux)',
  AGENT_TYPE_HOST_MACOS: 'Host (macOS)',
  AGENT_TYPE_HOST_WINDOWS: 'Host (Windows)',
  AGENT_TYPE_DB_INSPECTOR: 'DB · IdP Inspector',
  AGENT_TYPE_IDP_CONNECTOR: 'IdP Connector',
};

export const AgentsPanel: React.FC<AgentsPanelProps> = ({ data, onRefresh }) => {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const handleCollectNow = async (agentId: string, name: string) => {
    setBusyId(agentId);
    setNotice(null);
    try {
      const res = await api.triggerAgentCollectNow(agentId);
      setNotice(
        res.command.delivered
          ? `[${name}] ControlStream으로 즉시 수집 명령(${res.command.commandId})을 실시간 전달했습니다.`
          : `[${name}] 즉시 수집 명령(${res.command.commandId})을 대기열에 등록했습니다(다음 Heartbeat 시 전달).`,
      );
      await onRefresh();
    } finally {
      setBusyId(null);
    }
  };

  const agents = data?.agents ?? [];
  const onlineCount = agents.filter((a) => a.healthState !== 'AGENT_HEALTH_STATE_OFFLINE').length;
  const offlineCount = agents.length - onlineCount;

  return (
    <div className="stack-lg">
      {/* Agent Manager 헤더 */}
      <div className="card section-header">
        <div>
          <h3 className="card-title">
            <Radio size={18} className="pulse-green" /> gRPC Agent Manager (<code>{data?.protoPackage ?? 'auditpulse.agent.v1.AgentManager'}</code>)
          </h3>
          <p className="text-sm text-muted">
            수신 포트: <code>0.0.0.0:{data?.grpcPort ?? 50051}</code> · 등록 에이전트 <strong>{agents.length}대</strong>{' '}
            (온라인 {onlineCount} / 오프라인 {offlineCount}) · 자유 입력 없이 Protobuf <code>oneof typed_value</code>로만
            수집합니다.
          </p>
          <p className="text-xs text-muted" style={{ margin: '4px 0 0' }}>
            실행 예시: <code>npm run agents:once</code> (3개 에이전트 일괄 1회 수집) 또는 <code>npm run agents</code>{' '}
            (상시 연결 모드)
          </p>
        </div>
        <button className="btn btn-outline" onClick={onRefresh}>
          <RefreshCw size={15} /> 새로고침
        </button>
      </div>

      {notice && <div className="alert alert-success">{notice}</div>}

      {/* 등록된 분산 에이전트 목록 */}
      <div className="card">
        <h3 className="card-title">
          <Server size={16} /> 등록된 분산 Collector Agent ({agents.length}대)
        </h3>

        {agents.length === 0 ? (
          <div className="evidence-box">
            아직 연결된 에이전트가 없습니다. 터미널에서 <code>npm run agents:once</code> 또는{' '}
            <code>npm run agents</code>를 실행하면 Cloud / Host / DB·IdP 3개 에이전트가 gRPC Protobuf로 자동 등록 및
            전송합니다.
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>상태</th>
                  <th>에이전트 / 호스트</th>
                  <th>유형 / 존</th>
                  <th>수집기 (Capabilities)</th>
                  <th>최근 Heartbeat / 보고</th>
                  <th>원격 제어</th>
                </tr>
              </thead>
              <tbody>
                {agents.map((a) => {
                  const isOffline = a.healthState === 'AGENT_HEALTH_STATE_OFFLINE';
                  return (
                    <tr key={a.agentId}>
                      <td>
                        <span className={`badge ${isOffline ? 'badge-fail' : 'badge-pass'}`}>
                          {isOffline ? 'OFFLINE' : 'ONLINE'}
                        </span>
                      </td>
                      <td>
                        <strong>{a.displayName}</strong>
                        <div className="text-xs text-muted">
                          <code>{a.hostIdentifier}</code> · ID: <code>{a.agentId}</code>
                        </div>
                      </td>
                      <td>
                        <div>{TYPE_LABELS[a.agentType] ?? a.agentType}</div>
                        <span className="source-chip">{ZONE_LABELS[a.networkZone] ?? a.networkZone}</span>
                      </td>
                      <td>
                        <div className="checkbox-group">
                          {a.capabilities.map((c) => (
                            <code key={c}>{c}</code>
                          ))}
                        </div>
                      </td>
                      <td className="text-xs">
                        <div>HB: {a.lastHeartbeatAt.slice(0, 19).replace('T', ' ')}</div>
                        <div>보고: {a.lastReportAt ? a.lastReportAt.slice(0, 19).replace('T', ' ') : '-'}</div>
                      </td>
                      <td>
                        <button
                          className="btn btn-xs btn-primary"
                          disabled={busyId === a.agentId}
                          onClick={() => handleCollectNow(a.agentId, a.displayName)}
                        >
                          <Send size={12} /> 즉시 수집
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 보수적 집계 현황 (Worst-Case Aggregation) */}
      <div className="card">
        <h3 className="card-title">
          <Cpu size={16} /> 멀티 에이전트 보수적 집계 현황 (Worst-Case Aggregation ·{' '}
          {data?.aggregatedFacts.length ?? 0}개 항목)
        </h3>
        <p className="text-sm text-muted">
          동일 <code>fact_key</code>가 여러 에이전트에서 수집되면 보수적 기준(AND / MIN / MAX / 최저 보안등급 / 교집합)으로
          집계해 중앙 평가 엔진에 자동 반영합니다.
        </p>

        {(!data || data.aggregatedFacts.length === 0) ? (
          <div className="text-sm text-muted">에이전트로부터 수집된 팩트가 아직 없습니다.</div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Fact Key</th>
                  <th>집계 방식</th>
                  <th>최종 집계값</th>
                  <th>보고 에이전트</th>
                  <th>기준 결정(최약) 에이전트 · 대상 리소스</th>
                </tr>
              </thead>
              <tbody>
                {data.aggregatedFacts.map((agg) => (
                  <tr key={agg.factKey}>
                    <td>
                      <code>{agg.factKey}</code>
                    </td>
                    <td>
                      <span className="source-chip">{agg.aggregationMode}</span>
                    </td>
                    <td>
                      <strong>{JSON.stringify(agg.aggregatedValue)}</strong>
                    </td>
                    <td>{agg.contributingCount}대</td>
                    <td className="text-xs">
                      {agg.weakestAgents.map((w, idx) => (
                        <div key={idx} style={{ marginBottom: 4 }}>
                          <strong>{w.displayName}</strong> (<code>{w.targetResource}</code>) ={' '}
                          <code>{JSON.stringify(w.value)}</code>
                          {w.evidenceSha256 && (
                            <span className="text-muted"> · sha256:{w.evidenceSha256.slice(0, 10)}</span>
                          )}
                        </div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 최근 Protobuf ReportFacts 수신 이력 */}
      <div className="card">
        <h3 className="card-title">최근 Protobuf ReportFacts 수신 이력 ({data?.recentReports.length ?? 0}건)</h3>
        {(!data || data.recentReports.length === 0) ? (
          <div className="text-sm text-muted">수신 이력이 없습니다.</div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Report ID (멱등성 키)</th>
                  <th>에이전트</th>
                  <th>보고 시각 (UTC)</th>
                  <th>수용 / 거부</th>
                  <th>트리거된 평가 ID</th>
                </tr>
              </thead>
              <tbody>
                {data.recentReports.map((r) => (
                  <tr key={r.reportId}>
                    <td>
                      <code>{r.reportId}</code>
                    </td>
                    <td>{r.displayName}</td>
                    <td className="text-sm">{r.reportedAt.slice(0, 19).replace('T', ' ')}</td>
                    <td>
                      <span className="badge badge-pass">수용 {r.acceptedCount}</span>{' '}
                      {r.rejectedCount > 0 && <span className="badge badge-fail">거부 {r.rejectedCount}</span>}
                    </td>
                    <td>
                      <code>{r.evaluationRunId ?? '-'}</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
