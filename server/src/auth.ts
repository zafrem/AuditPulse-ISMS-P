import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export type Role = 'SYSTEM_ADMIN' | 'COMPLIANCE_ADMIN' | 'DOMAIN_OWNER' | 'AUDITOR';

export interface Actor {
  name: string;
  role: Role;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      actor?: Actor;
    }
  }
}

const ROLES: readonly Role[] = ['SYSTEM_ADMIN', 'COMPLIANCE_ADMIN', 'DOMAIN_OWNER', 'AUDITOR'];

export const DEV_ACTOR: Actor = { name: 'dev-local', role: 'SYSTEM_ADMIN' };

export const ALL_ROLES: readonly Role[] = ROLES;
export const WRITE_POSTURE_ROLES: readonly Role[] = ['SYSTEM_ADMIN', 'COMPLIANCE_ADMIN', 'DOMAIN_OWNER'];
export const COMPLIANCE_ROLES: readonly Role[] = ['SYSTEM_ADMIN', 'COMPLIANCE_ADMIN'];
export const AUDIT_READ_ROLES: readonly Role[] = ['SYSTEM_ADMIN', 'COMPLIANCE_ADMIN', 'AUDITOR'];

export function isProduction(): boolean {
  return process.env.NODE_ENV === 'production';
}

function sha256(value: string): Buffer {
  return crypto.createHash('sha256').update(value).digest();
}

/** 상수 시간 문자열 비교 (길이 정보 노출 방지를 위해 해시 후 비교) */
export function safeEqual(a: string, b: string): boolean {
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

export interface AuthConfig {
  /** 토큰 SHA-256 다이제스트(hex) → Actor */
  tokens: Map<string, Actor>;
}

/**
 * AUDITPULSE_API_TOKENS 형식: `이름:ROLE:토큰` 을 쉼표로 구분
 * 예) alice:COMPLIANCE_ADMIN:s3cr3t,bob:AUDITOR:t0ken
 */
export function parseApiTokens(raw: string | undefined): AuthConfig {
  const tokens = new Map<string, Actor>();
  for (const entry of (raw ?? '').split(',')) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const first = trimmed.indexOf(':');
    const second = trimmed.indexOf(':', first + 1);
    if (first <= 0 || second <= first + 1) {
      throw new Error('AUDITPULSE_API_TOKENS 형식 오류: "이름:ROLE:토큰"');
    }
    const name = trimmed.slice(0, first);
    const role = trimmed.slice(first + 1, second) as Role;
    const token = trimmed.slice(second + 1);
    if (!ROLES.includes(role)) {
      throw new Error(`AUDITPULSE_API_TOKENS: 알 수 없는 역할 ${role} (허용: ${ROLES.join(', ')})`);
    }
    if (token.length < 16) {
      throw new Error(`AUDITPULSE_API_TOKENS: ${name}의 토큰은 16자 이상이어야 합니다.`);
    }
    tokens.set(sha256(token).toString('hex'), { name, role });
  }
  return { tokens };
}

/** 운영 환경에서 토큰 미설정 시 기동을 거부한다. */
export function assertAuthConfigured(config: AuthConfig): void {
  if (isProduction() && config.tokens.size === 0) {
    throw new Error('운영 환경(NODE_ENV=production)에서는 AUDITPULSE_API_TOKENS 설정이 필수입니다.');
  }
}

export function authenticate(config: AuthConfig) {
  let warnedDev = false;
  return (req: Request, res: Response, next: NextFunction): void => {
    if (config.tokens.size === 0) {
      // 개발 모드(비운영) 전용: 토큰 미설정 시 로컬 관리자 권한
      if (!warnedDev) {
        warnedDev = true;
        console.warn('[AuditPulse-ISMS-P] 경고: AUDITPULSE_API_TOKENS 미설정 - 개발 모드(인증 없음)로 동작합니다.');
      }
      req.actor = DEV_ACTOR;
      next();
      return;
    }

    const header = req.headers.authorization ?? '';
    const match = /^Bearer\s+(.+)$/i.exec(header);
    const actor = match ? config.tokens.get(sha256(match[1].trim()).toString('hex')) : undefined;
    if (!actor) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      res.status(401).json({ message: '인증이 필요합니다. (Authorization: Bearer <API 토큰>)' });
      return;
    }
    req.actor = actor;
    next();
  };
}

export function authorize(...roles: readonly Role[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.actor || !roles.includes(req.actor.role)) {
      res.status(403).json({ message: `권한이 없습니다. (필요 역할: ${roles.join(' / ')})` });
      return;
    }
    next();
  };
}

export function actorName(req: Request): string {
  return req.actor?.name ?? 'UNKNOWN';
}
