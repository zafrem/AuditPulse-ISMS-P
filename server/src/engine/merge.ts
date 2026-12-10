import { isAutomatedSource, isStaleFact } from './freshness.js';
import type { FactEntry, FactValue, OverrideReasonCode } from '../types.js';

export const OVERRIDE_REASON_CODES: readonly OverrideReasonCode[] = [
  'COLLECTOR_MISCONFIGURED',
  'OUT_OF_SCOPE_SYSTEM',
  'COMPENSATING_CONTROL_VERIFIED',
  'MANUAL_VERIFICATION_COMPLETED',
];

export const OVERRIDE_VALID_DAYS = 30;

export interface MergeConflict {
  factKey: string;
  autoSource: string;
  autoValue: FactValue;
  autoCollectedAt: string;
  manualValue: FactValue;
}

export interface MergeResult {
  facts: Record<string, FactEntry>;
  applied: string[];
  /** 사유 코드와 함께 자동 수집값을 덮어쓴 필드 */
  overridden: string[];
  /** 활성 오버라이드 때문에 반영되지 않은 자동 수집값 */
  heldByOverride: string[];
  /** 사유 없이 자동 수집값을 덮어쓰려다 거부된 필드 */
  conflicts: MergeConflict[];
}

function sameValue(a: FactValue, b: FactValue): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function isOverrideActive(entry: FactEntry | undefined, now: Date): boolean {
  return Boolean(entry?.override && Date.parse(entry.override.expiresAt) > now.getTime());
}

/**
 * 입력 출처 우선순위 병합 (FR-INP-005)
 * 1) 자동 수집(에이전트/커넥터) 값이 기본 우선한다.
 * 2) 수동 입력이 신선한 자동 수집값과 다르면 사유 코드(overrides) 없이는 거부(conflict)한다.
 * 3) 오버라이드는 OVERRIDE_VALID_DAYS일간 유지되며, 그동안 들어온 자동 수집값은 latestAuto로만 기록한다.
 */
export function mergeFacts(
  current: Record<string, FactEntry>,
  incoming: Record<string, FactEntry>,
  opts: { actor: string; overrides?: Record<string, OverrideReasonCode>; now?: Date },
): MergeResult {
  const now = opts.now ?? new Date();
  const facts: Record<string, FactEntry> = { ...current };
  const result: MergeResult = { facts, applied: [], overridden: [], heldByOverride: [], conflicts: [] };

  for (const [key, inc] of Object.entries(incoming)) {
    const ex = current[key];
    const overrideActive = isOverrideActive(ex, now);

    if (isAutomatedSource(inc.source)) {
      if (ex && overrideActive && ex.override) {
        facts[key] = {
          ...ex,
          override: {
            ...ex.override,
            latestAuto: { value: inc.value, source: inc.source, collectedAt: inc.collectedAt },
          },
        };
        result.heldByOverride.push(key);
      } else {
        facts[key] = inc; // 만료된 오버라이드는 여기서 제거됨
        result.applied.push(key);
      }
      continue;
    }

    // 수동 입력
    const exIsFreshAuto = ex && isAutomatedSource(ex.source) && !isStaleFact(ex, now);
    if (ex && (exIsFreshAuto || overrideActive) && !sameValue(ex.value, inc.value)) {
      const reason = opts.overrides?.[key];
      if (exIsFreshAuto) {
        if (!reason) {
          result.conflicts.push({
            factKey: key,
            autoSource: ex.source,
            autoValue: ex.value,
            autoCollectedAt: ex.collectedAt,
            manualValue: inc.value,
          });
          continue;
        }
        facts[key] = {
          ...inc,
          override: {
            reasonCode: reason,
            actor: opts.actor,
            overriddenAt: now.toISOString(),
            expiresAt: new Date(now.getTime() + OVERRIDE_VALID_DAYS * 86400000).toISOString(),
            previous: { value: ex.value, source: ex.source, collectedAt: ex.collectedAt },
          },
        };
        result.overridden.push(key);
        continue;
      }
      // 이미 정당화된 오버라이드가 유효: 값만 갱신하고 기존 사유를 유지
      facts[key] = { ...inc, override: ex!.override };
      result.applied.push(key);
      continue;
    }
    // 기본값(DEFAULT)은 동일 값이라도 사람이 확인·입력한 시점부터 실제 입력으로 인정한다.
    if (!ex || ex.source === 'DEFAULT' || !sameValue(ex.value, inc.value)) {
      facts[key] = inc;
      result.applied.push(key);
    }
    // 그 외 값이 동일하면 기존 항목(출처·수집시각)을 유지한다.
  }

  return result;
}
