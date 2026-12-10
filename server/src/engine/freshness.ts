import type { FactEntry, InputSource } from '../types.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/**
 * 출처별 관측값 유효 기간 (ms). null이면 만료 개념 없음.
 * - 에이전트: 수집 주기(2분)보다 충분히 길게 24시간. 죽은 에이전트의 값이 영구히 판정에 쓰이는 것을 방지한다.
 * - 커넥터: 7일
 * - 수동 입력/설정 파일: 1년 (연 1회 재확인)
 * - DEFAULT(초기 기본값)는 별도로 DEFAULT_VALUE 품질 이슈로 표기한다.
 */
export const FACT_MAX_AGE_MS: Record<InputSource, number | null> = {
  AGENT_GRPC: 24 * HOUR,
  CONNECTOR_AWS: 7 * DAY,
  CONNECTOR_CLOUD_MOCK: 7 * DAY,
  CONFIG_FILE_UPLOAD: 365 * DAY,
  WEB_FORM: 365 * DAY,
  DEFAULT: null,
};

export const AUTOMATED_SOURCES: readonly InputSource[] = ['AGENT_GRPC', 'CONNECTOR_AWS', 'CONNECTOR_CLOUD_MOCK'];

export function isAutomatedSource(source: InputSource): boolean {
  return AUTOMATED_SOURCES.includes(source);
}

export function factAgeMs(entry: FactEntry, now: Date): number {
  const collected = Date.parse(entry.collectedAt);
  return Number.isNaN(collected) ? Number.POSITIVE_INFINITY : now.getTime() - collected;
}

export function isStaleFact(entry: FactEntry, now: Date): boolean {
  const max = FACT_MAX_AGE_MS[entry.source];
  if (max === null || max === undefined) return false;
  return factAgeMs(entry, now) > max;
}

export function describeAge(entry: FactEntry, now: Date): string {
  const hours = Math.floor(factAgeMs(entry, now) / HOUR);
  return hours >= 48 ? `${Math.floor(hours / 24)}일 전` : `${hours}시간 전`;
}
