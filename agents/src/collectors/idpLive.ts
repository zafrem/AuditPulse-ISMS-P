import { CollectorSkip, clampInt, type AgentObservationInput, type Collector } from '../collect.js';

interface OktaPolicy {
  status?: string;
  name?: string;
  settings?: {
    password?: {
      complexity?: {
        minLength?: number;
        minLowerCase?: number;
        minUpperCase?: number;
        minNumber?: number;
        minSymbol?: number;
      };
    };
    factors?: Record<string, { enroll?: { self?: string } }>;
  };
}

interface OktaUser {
  status?: string;
  lastLogin?: string | null;
}

interface GraphConditionalAccessPolicy {
  state?: string;
  grantControls?: {
    builtInControls?: string[];
  };
}

/**
 * Okta Read-Only API 실수집기 (사용자 이름·이메일 등 개인정보 미수집, 정책·마지막 로그인 경과일만 수집)
 * - AGENT_OKTA_DOMAIN: 예) company.okta.com
 * - AGENT_OKTA_API_TOKEN: Read-Only SSWS API 토큰
 */
export function createOktaCollector(opts?: {
  domain?: string;
  token?: string;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}): Collector {
  return {
    name: 'idp_okta_live',
    run: async (): Promise<AgentObservationInput[]> => {
      const domain = (opts?.domain ?? process.env.AGENT_OKTA_DOMAIN ?? '').trim().replace(/^https?:\/\//, '');
      const token = (opts?.token ?? process.env.AGENT_OKTA_API_TOKEN ?? '').trim();
      if (!domain || !token) throw new CollectorSkip('OKTA_NOT_CONFIGURED', 'AGENT_OKTA_DOMAIN/TOKEN 미설정');

      const doFetch = opts?.fetchImpl ?? fetch;
      const now = opts?.now ?? (() => new Date());
      const headers = {
        Authorization: `SSWS ${token}`,
        Accept: 'application/json',
      };
      const base = `https://${domain}/api/v1`;
      const out: AgentObservationInput[] = [];

      // 1. Password 정책 조회
      const pwRes = await doFetch(`${base}/policies?type=PASSWORD`, { headers, signal: AbortSignal.timeout(8000) });
      if (pwRes.ok) {
        const policies = (await pwRes.json()) as OktaPolicy[];
        const active = policies.filter((p) => p.status === 'ACTIVE');
        const lengths = active
          .map((p) => p.settings?.password?.complexity?.minLength)
          .filter((n): n is number => typeof n === 'number');
        if (lengths.length > 0) {
          const minLen = Math.min(...lengths);
          out.push({
            factKey: 'tech.password_min_length',
            collectorName: 'idp_okta_live',
            targetResource: `okta://${domain}/policies/PASSWORD`,
            value: clampInt(minLen, 4, 64),
            valueKind: 'int',
            rawSnapshotForHash: { domain, activePasswordPolicyCount: active.length, minLength: minLen },
          });
        }
        const complexities = active
          .map((p) => {
            const c = p.settings?.password?.complexity;
            if (!c) return null;
            return [c.minLowerCase, c.minUpperCase, c.minNumber, c.minSymbol].filter((v) => (v ?? 0) > 0).length;
          })
          .filter((n): n is number => typeof n === 'number' && n > 0);
        if (complexities.length > 0) {
          const minTypes = Math.min(...complexities);
          out.push({
            factKey: 'tech.password_complexity_types',
            collectorName: 'idp_okta_live',
            targetResource: `okta://${domain}/policies/PASSWORD`,
            value: clampInt(minTypes, 1, 4),
            valueKind: 'int',
            rawSnapshotForHash: { domain, minComplexityTypes: minTypes },
          });
        }
      }

      // 2. MFA 등록 정책 조회
      const mfaRes = await doFetch(`${base}/policies?type=MFA_ENROLL`, { headers, signal: AbortSignal.timeout(8000) });
      if (mfaRes.ok) {
        const policies = (await mfaRes.json()) as OktaPolicy[];
        const active = policies.filter((p) => p.status === 'ACTIVE');
        if (active.length > 0) {
          const required = active.some((p) =>
            Object.values(p.settings?.factors ?? {}).some((f) => f.enroll?.self === 'REQUIRED'),
          );
          out.push({
            factKey: 'tech.admin_mfa_enabled',
            collectorName: 'idp_okta_live',
            targetResource: `okta://${domain}/policies/MFA_ENROLL`,
            value: required,
            valueKind: 'bool',
            rawSnapshotForHash: { domain, activeMfaPolicyCount: active.length, mfaRequired: required },
          });
        }
      }

      // 3. 활성 사용자 최대 미사용 경과일 (타임스탬프 수치만 집계, PII 미수집)
      const usersRes = await doFetch(`${base}/users?filter=status%20eq%20%22ACTIVE%22&limit=200`, {
        headers,
        signal: AbortSignal.timeout(8000),
      });
      if (usersRes.ok) {
        const users = (await usersRes.json()) as OktaUser[];
        const nowMs = now().getTime();
        const idleDays = users
          .filter((u) => typeof u.lastLogin === 'string')
          .map((u) => Math.floor((nowMs - Date.parse(u.lastLogin!)) / (1000 * 60 * 60 * 24)))
          .filter((d) => Number.isFinite(d) && d >= 0);
        if (idleDays.length > 0) {
          const maxIdle = Math.max(...idleDays);
          out.push({
            factKey: 'tech.unused_credential_max_days',
            collectorName: 'idp_okta_live',
            targetResource: `okta://${domain}/users/active-idle`,
            value: clampInt(maxIdle, 0, 3650),
            valueKind: 'int',
            rawSnapshotForHash: { domain, activeUsersSampled: idleDays.length, maxIdleDays: maxIdle },
          });
        }
      }

      if (out.length === 0) {
        throw new CollectorSkip('OKTA_NO_DETERMINABLE_FACTS', 'Okta API에서 판정 가능한 항목을 얻지 못했습니다');
      }
      return out;
    },
  };
}

/**
 * Microsoft Entra ID (Graph API Read-Only) 실수집기
 * - AGENT_GRAPH_ACCESS_TOKEN: Policy.Read.All 권한을 가진 Bearer 토큰
 */
export function createEntraIdCollector(opts?: {
  accessToken?: string;
  fetchImpl?: typeof fetch;
}): Collector {
  return {
    name: 'idp_entra_live',
    run: async (): Promise<AgentObservationInput[]> => {
      const token = (opts?.accessToken ?? process.env.AGENT_GRAPH_ACCESS_TOKEN ?? '').trim();
      if (!token) throw new CollectorSkip('ENTRA_NOT_CONFIGURED', 'AGENT_GRAPH_ACCESS_TOKEN 미설정');

      const doFetch = opts?.fetchImpl ?? fetch;
      const res = await doFetch('https://graph.microsoft.com/v1.0/identity/conditionalAccess/policies', {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        throw new Error(`Graph API 오류: HTTP ${res.status}`);
      }
      const data = (await res.json()) as { value?: GraphConditionalAccessPolicy[] };
      const policies = data.value ?? [];
      const enabledMfa = policies.some(
        (p) => p.state === 'enabled' && (p.grantControls?.builtInControls ?? []).includes('mfa'),
      );
      return [
        {
          factKey: 'tech.admin_mfa_enabled',
          collectorName: 'idp_entra_live',
          targetResource: 'entra://conditional-access/mfa',
          value: enabledMfa,
          valueKind: 'bool',
          rawSnapshotForHash: { policyCount: policies.length, enabledMfaPolicyFound: enabledMfa },
        },
      ];
    },
  };
}
