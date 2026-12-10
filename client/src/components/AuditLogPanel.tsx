import React from 'react';
import { History } from 'lucide-react';
import type { AuditLogEntry } from '../types';

interface AuditLogPanelProps {
  logs: AuditLogEntry[];
}

export const AuditLogPanel: React.FC<AuditLogPanelProps> = ({ logs }) => {
  return (
    <div className="card">
      <h3 className="card-title">
        <History size={18} /> 위변조 방지 감사 로그 (최근 {logs.length}건)
      </h3>
      <p className="text-sm text-muted">
        모든 현황 수정, 설정 파일 임포트, 증적 등록, 법령 동기화, 규칙 승인, 평가 실행 및 리포트 추출 이력이 자동
        기록됩니다.
      </p>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>#</th>
              <th>시각 (UTC)</th>
              <th>행위자</th>
              <th>액션</th>
              <th>대상</th>
              <th>상세 내용</th>
            </tr>
          </thead>
          <tbody>
            {logs.map((log) => (
              <tr key={log.id}>
                <td>{log.id}</td>
                <td className="text-sm">{log.timestamp.slice(0, 19).replace('T', ' ')}</td>
                <td>
                  <span className="source-chip">{log.actor}</span>
                </td>
                <td>
                  <code>{log.action}</code>
                </td>
                <td className="text-sm">{log.target}</td>
                <td className="text-sm">{log.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
