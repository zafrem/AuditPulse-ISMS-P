import type { EvidenceRecord, FactEntry, FactFieldDefinition, InputSource, PostureSnapshot } from '../types.js';
import { EXTENDED_FACT_SCHEMA } from './extendedControls.js';

export const FACT_SCHEMA_VERSION = '2.0.0';

export const FACT_SCHEMA: FactFieldDefinition[] = [
  // === 1. 기업 프로필 (적용 대상 자동 판별용) ===
  {
    key: 'company.industry',
    category: 'company_profile',
    section: '기업 프로필 (적용 기준 자동 분기)',
    label: '주요 업종',
    description: 'ISMS-P 의무 대상 및 업종별 추가 규제 판별에 사용됩니다.',
    type: 'enum',
    required: true,
    options: [
      { value: 'IT_SAAS', label: 'IT / SaaS / 플랫폼' },
      { value: 'ECOMMERCE', label: '전자상거래 / 커머스' },
      { value: 'FINTECH', label: '금융 / 핀테크' },
      { value: 'HEALTHCARE', label: '의료 / 헬스케어' },
      { value: 'MANUFACTURING', label: '제조 / 기타 일반기업' },
    ],
    defaultValue: 'IT_SAAS',
  },
  {
    key: 'company.ict_annual_revenue_krw_billion',
    category: 'company_profile',
    section: '기업 프로필 (적용 기준 자동 분기)',
    label: '정보통신서비스 부문 전년도 매출액 (억 원)',
    description: '100억 원 이상 시 ISMS 의무 대상 요건 중 하나에 해당합니다.',
    type: 'number',
    required: true,
    unit: '억 원',
    min: 0,
    max: 1000000,
    defaultValue: 150,
  },
  {
    key: 'company.daily_active_users',
    category: 'company_profile',
    section: '기업 프로필 (적용 기준 자동 분기)',
    label: '전년도 말 직전 3개월 일일평균 이용자 수',
    description: '100만 명 이상 시 ISMS 의무 대상에 해당합니다.',
    type: 'integer',
    required: true,
    unit: '명',
    min: 0,
    max: 100000000,
    defaultValue: 85000,
  },
  {
    key: 'company.personal_info_records_count',
    category: 'company_profile',
    section: '기업 프로필 (적용 기준 자동 분기)',
    label: '보유 정보주체(개인정보) 수',
    description: '5만 명 이상 시 접속기록 2년 보관 등 강화된 안전성 확보조치가 자동 적용됩니다.',
    type: 'integer',
    required: true,
    unit: '명',
    min: 0,
    max: 100000000,
    defaultValue: 120000,
  },
  {
    key: 'company.processes_unique_id',
    category: 'company_profile',
    section: '기업 프로필 (적용 기준 자동 분기)',
    label: '고유식별정보(주민등록번호·여권·운전면허·외국인등록번호) 처리 여부',
    description: '처리 시 고유식별정보 암호화 및 2년 접속기록 보관 요건이 적용됩니다.',
    type: 'boolean',
    required: true,
    defaultValue: true,
  },
  {
    key: 'company.processes_sensitive_info',
    category: 'company_profile',
    section: '기업 프로필 (적용 기준 자동 분기)',
    label: '민감정보(건강·유전·범죄경력 등) 처리 여부',
    description: '처리 시 별도 동의 및 강화된 보호조치가 적용됩니다.',
    type: 'boolean',
    required: true,
    defaultValue: false,
  },
  {
    key: 'company.uses_cloud',
    category: 'company_profile',
    section: '기업 프로필 (적용 기준 자동 분기)',
    label: '퍼블릭 클라우드(AWS/GCP/Azure 등) 사용 여부',
    description: '사용 시 클라우드 퍼블릭 접근 차단 및 IAM 통제 규칙이 활성화됩니다.',
    type: 'boolean',
    required: true,
    defaultValue: true,
  },
  {
    key: 'company.outsources_personal_info',
    category: 'company_profile',
    section: '기업 프로필 (적용 기준 자동 분기)',
    label: '개인정보 처리업무 외부 위탁 여부',
    description: '위탁 시 위탁계약서 필수조항 및 수탁사 연 1회 교육·점검 규칙이 적용됩니다.',
    type: 'boolean',
    required: true,
    defaultValue: true,
  },
  {
    key: 'company.cross_border_transfer',
    category: 'company_profile',
    section: '기업 프로필 (적용 기준 자동 분기)',
    label: '개인정보 국외 이전 여부 (해외 SaaS/클라우드 리전 포함)',
    description: '해당 시 국외이전 고지·동의 및 보호조치 규칙이 적용됩니다.',
    type: 'boolean',
    required: true,
    defaultValue: false,
  },

  // === 2. 기술적 보호대책 (정형 설정값 / 인프라 자동 수집) ===
  {
    key: 'tech.admin_mfa_enabled',
    category: 'technical',
    section: '접근통제 및 인증',
    label: '개인정보처리시스템 관리자 다중인증(MFA) 적용 여부',
    description: '외부망 접속 또는 관리자 콘솔 접근 시 안전한 인증수단(2FA/MFA) 적용 여부',
    type: 'boolean',
    required: true,
    defaultValue: true,
  },
  {
    key: 'tech.password_min_length',
    category: 'technical',
    section: '접근통제 및 인증',
    label: '비밀번호 최소 길이',
    description: '영문·숫자·특수문자 조합 기준 최소 8자리(2종 조합 시 10자리) 이상 권고',
    type: 'integer',
    required: true,
    unit: '자리',
    min: 4,
    max: 64,
    defaultValue: 10,
  },
  {
    key: 'tech.password_complexity_types',
    category: 'technical',
    section: '접근통제 및 인증',
    label: '비밀번호 필수 문자 종류 수 (대/소문자, 숫자, 특수문자)',
    description: '최소 2종류 이상 조합(10자리) 또는 3종류 이상 조합(8자리) 적용 여부',
    type: 'integer',
    required: true,
    unit: '종',
    min: 1,
    max: 4,
    defaultValue: 3,
  },
  {
    key: 'tech.access_rights_review_interval_days',
    category: 'technical',
    section: '접근통제 및 인증',
    label: '접근권한 정기 검토 주기 (일)',
    description: '반기 1회(180일 이내) 이상 검토 및 퇴사·보직변경 시 지체 없는 권한 말소',
    type: 'integer',
    required: true,
    unit: '일',
    min: 1,
    max: 730,
    defaultValue: 180,
  },
  {
    key: 'tech.terminated_account_revoked_within_hours',
    category: 'technical',
    section: '접근통제 및 인증',
    label: '퇴사자/인사이동 계정 권한 회수 소요시간 (시간)',
    description: '지체 없이(권장 24시간 이내) 접근권한 변경 또는 말소 처리',
    type: 'integer',
    required: true,
    unit: '시간',
    min: 0,
    max: 720,
    defaultValue: 24,
  },
  {
    key: 'tech.access_log_retention_days',
    category: 'technical',
    section: '접속기록 및 로깅',
    label: '개인정보처리시스템 접속기록 보관기간 (일)',
    description: '기본 1년(365일), 정보주체 5만 명 이상 또는 고유식별·민감정보 처리 시 2년(730일) 이상',
    type: 'integer',
    required: true,
    unit: '일',
    min: 0,
    max: 3650,
    defaultValue: 365, // 의도적 초기 미흡 예시 (5만 명 이상 기업이므로 730일 필요 -> FAIL 확인 가능)
  },
  {
    key: 'tech.access_log_monthly_audit_enabled',
    category: 'technical',
    section: '접속기록 및 로깅',
    label: '접속기록 월 1회 이상 정기 점검 체계 여부',
    description: '안전성 확보조치 기준 제8조 제2항: 월 1회 이상 접속기록 점검',
    type: 'boolean',
    required: true,
    defaultValue: true,
  },
  {
    key: 'tech.encrypted_fields',
    category: 'technical',
    section: '암호화 및 네트워크 보안',
    label: '저장 시 암호화 적용 항목 (다중 선택)',
    description: '비밀번호(일방향), 고유식별정보, 계좌번호, 바이오정보 등 저장 암호화 적용 범위',
    type: 'multi_select',
    required: true,
    options: [
      { value: 'PASSWORD_HASH', label: '비밀번호 (일방향 해시)' },
      { value: 'UNIQUE_ID', label: '고유식별정보 (주민번호 등)' },
      { value: 'BANK_ACCOUNT', label: '계좌번호 / 카드번호' },
      { value: 'BIOMETRIC', label: '바이오정보' },
    ],
    defaultValue: ['PASSWORD_HASH', 'BANK_ACCOUNT'], // UNIQUE_ID 누락 예시 -> FAIL 확인 가능
  },
  {
    key: 'tech.tls_min_version',
    category: 'technical',
    section: '암호화 및 네트워크 보안',
    label: '외부 전송구간 최소 TLS 버전',
    description: '개인정보 및 인증정보 송수신 구간에 TLS 1.2 이상 안전한 암호화 프로토콜 적용',
    type: 'enum',
    required: true,
    options: [
      { value: 'NONE', label: '미적용 (HTTP)' },
      { value: 'TLS_1_0', label: 'TLS 1.0 / 1.1 (취약)' },
      { value: 'TLS_1_2', label: 'TLS 1.2' },
      { value: 'TLS_1_3', label: 'TLS 1.3' },
    ],
    defaultValue: 'TLS_1_3',
  },
  {
    key: 'tech.cloud_public_storage_blocked',
    category: 'technical',
    section: '암호화 및 네트워크 보안',
    label: '클라우드 스토리지(S3/GCS 등) 퍼블릭 접근 차단 정책 적용 여부',
    description: '계정/버킷 단위 Block Public Access 활성화 여부',
    type: 'boolean',
    required: true,
    defaultValue: true,
    visibleWhen: [{ fact: 'company.uses_cloud', op: '==', value: true }],
  },
  {
    key: 'tech.vulnerability_scan_interval_days',
    category: 'technical',
    section: '시스템·백업·취약점 관리',
    label: '주요 정보자산 취약점 점검 주기 (일)',
    description: '연 1회(365일) 이상 정기 취약점 점검 수행 (권장 반기 1회)',
    type: 'integer',
    required: true,
    unit: '일',
    min: 1,
    max: 1095,
    defaultValue: 180,
  },
  {
    key: 'tech.backup_recovery_tested_within_days',
    category: 'technical',
    section: '시스템·백업·취약점 관리',
    label: '최근 백업 복구 테스트 경과 일수 (일)',
    description: '정기 백업 및 연 1회(365일 이내) 이상 복구 가능성 테스트 수행',
    type: 'integer',
    required: true,
    unit: '일',
    min: 0,
    max: 1095,
    defaultValue: 90,
  },
  {
    key: 'tech.antimalware_auto_update',
    category: 'technical',
    section: '시스템·백업·취약점 관리',
    label: '악성코드 방지(백신/EDR) 자동 업데이트 및 실시간 감시 여부',
    description: '개인정보처리시스템 및 업무용 단말에 최신 보안 프로그램 유지',
    type: 'boolean',
    required: true,
    defaultValue: true,
  },

  // === 2-1. 자동 수집 전용 기술 항목 (기본값 없음: 수집·입력 전에는 판정 불가 UNKNOWN) ===
  {
    key: 'tech.admin_ports_restricted',
    category: 'technical',
    section: '클라우드·호스트 보안 설정 (자동 수집)',
    label: '관리·DB 포트(SSH/RDP/DB 등) 인터넷 전체 개방 없음',
    description: '사용 중인 보안그룹 중 0.0.0.0/0 또는 ::/0 에 관리·DB 포트가 열려 있지 않으면 예',
    type: 'boolean',
    required: false,
    defaultValue: null,
  },
  {
    key: 'tech.cloud_volumes_encrypted',
    category: 'technical',
    section: '클라우드·호스트 보안 설정 (자동 수집)',
    label: '클라우드 디스크·DB 저장 암호화 적용',
    description: 'EBS 볼륨과 RDS 인스턴스가 모두 저장 시 암호화되어 있으면 예',
    type: 'boolean',
    required: false,
    defaultValue: null,
  },
  {
    key: 'tech.kms_key_rotation_enabled',
    category: 'technical',
    section: '클라우드·호스트 보안 설정 (자동 수집)',
    label: 'KMS 고객관리형 키 자동 교체 적용',
    description: '활성 고객관리형 대칭키가 모두 자동 교체(로테이션)되면 예 (해당 키가 없으면 예)',
    type: 'boolean',
    required: false,
    defaultValue: null,
  },
  {
    key: 'tech.unused_credential_max_days',
    category: 'technical',
    section: '클라우드·호스트 보안 설정 (자동 수집)',
    label: '가장 오래 미사용된 활성 자격증명 경과일 (일)',
    description: '활성 상태인 IAM 콘솔 비밀번호·액세스 키 중 마지막 사용 이후 가장 오래된 경과일',
    type: 'integer',
    required: false,
    unit: '일',
    min: 0,
    max: 3650,
    defaultValue: null,
  },
  {
    key: 'tech.iam_access_key_max_age_days',
    category: 'technical',
    section: '클라우드·호스트 보안 설정 (자동 수집)',
    label: 'IAM 액세스 키 최대 사용 기간 (일)',
    description: '활성 액세스 키 중 가장 오래된 키의 생성·교체 후 경과일',
    type: 'integer',
    required: false,
    unit: '일',
    min: 0,
    max: 3650,
    defaultValue: null,
  },
  {
    key: 'tech.threat_detection_enabled',
    category: 'technical',
    section: '클라우드·호스트 보안 설정 (자동 수집)',
    label: '위협 탐지(이상행위 모니터링) 서비스 활성화',
    description: 'AWS GuardDuty 등 위협 탐지 서비스가 활성화되어 있으면 예 (타사 솔루션 사용 시 사유 코드와 함께 수동 입력)',
    type: 'boolean',
    required: false,
    defaultValue: null,
  },
  {
    key: 'tech.ssh_root_login_disabled',
    category: 'technical',
    section: '클라우드·호스트 보안 설정 (자동 수집)',
    label: 'SSH root 직접 로그인 차단',
    description: 'sshd 설정 PermitRootLogin 이 no 이면 예',
    type: 'boolean',
    required: false,
    defaultValue: null,
  },
  {
    key: 'tech.time_sync_enabled',
    category: 'technical',
    section: '클라우드·호스트 보안 설정 (자동 수집)',
    label: '시스템 시각 동기화(NTP) 정상',
    description: '호스트 시각이 NTP로 동기화되어 있으면 예',
    type: 'boolean',
    required: false,
    defaultValue: null,
  },
  {
    key: 'tech.host_firewall_enabled',
    category: 'technical',
    section: '클라우드·호스트 보안 설정 (자동 수집)',
    label: '호스트 방화벽 활성화',
    description: 'firewalld 또는 ufw 가 활성화되어 있으면 예',
    type: 'boolean',
    required: false,
    defaultValue: null,
  },

  // === 3. 관리적·개인정보 처리단계별 통제 (정형 상태값 + 증적 메타데이터) ===
  {
    key: 'admin.ciso_cpo_designated',
    category: 'administrative',
    section: '관리체계 및 조직',
    label: '정보보호 최고책임자(CISO) 및 개인정보 보호책임자(CPO) 공식 지정 여부',
    description: '임명장 또는 조직규정으로 공식 지정 및 역할 명시',
    type: 'boolean',
    required: true,
    defaultValue: true,
    requiresEvidence: true,
    defaultRenewalDays: 365,
  },
  {
    key: 'admin.internal_management_plan_established',
    category: 'administrative',
    section: '관리체계 및 조직',
    label: '내부관리계획 수립 및 연 1회 정기 검토 여부',
    description: '개인정보보호법 제29조 및 안전성 확보조치 기준 제4조 필수 사항',
    type: 'boolean',
    required: true,
    defaultValue: true,
    requiresEvidence: true,
    defaultRenewalDays: 365,
  },
  {
    key: 'admin.asset_inventory_maintained',
    category: 'administrative',
    section: '관리체계 및 조직',
    label: '정보자산 목록 및 개인정보 흐름표 최신화 여부',
    description: '자산 중요도 분류 및 개인정보 수집·저장·이용·파기 흐름도 관리',
    type: 'boolean',
    required: true,
    defaultValue: true,
    requiresEvidence: true,
    defaultRenewalDays: 365,
  },
  {
    key: 'admin.risk_assessment_completed',
    category: 'administrative',
    section: '위험관리 및 감사',
    label: '연 1회 이상 위험평가 및 정보보호 대책 수립 완료 여부',
    description: 'ISMS-P 1.2 위험관리 핵심 필수 통제항목',
    type: 'boolean',
    required: true,
    defaultValue: true,
    requiresEvidence: true,
    defaultRenewalDays: 365,
  },
  {
    key: 'admin.security_training_completion_rate',
    category: 'administrative',
    section: '위험관리 및 감사',
    label: '최근 1년 전 임직원 정보보호·개인정보 교육 이수율 (%)',
    description: '전 임직원 및 개인정보취급자 대상 연 1회 이상 교육 실시 (목표 95% 이상)',
    type: 'number',
    required: true,
    unit: '%',
    min: 0,
    max: 100,
    defaultValue: 96,
    requiresEvidence: true,
    defaultRenewalDays: 365,
  },
  {
    key: 'admin.internal_audit_completed',
    category: 'administrative',
    section: '위험관리 및 감사',
    label: '독립적인 내부감사 연 1회 이상 수행 여부',
    description: 'ISMS-P 1.4.2 관리체계 점검 및 내부감사 수행 결과 보고',
    type: 'boolean',
    required: true,
    defaultValue: false, // 의도적 초기 미흡 예시 -> FAIL
    requiresEvidence: true,
    defaultRenewalDays: 365,
  },
  {
    key: 'privacy.policy_published_and_updated',
    category: 'administrative',
    section: '개인정보 처리단계별 통제',
    label: '개인정보 처리방침 홈페이지 첫 화면 공개 및 최신화 여부',
    description: '개인정보보호법 제30조: 법정 필수 기재사항 포함 및 변경 시 고지',
    type: 'boolean',
    required: true,
    defaultValue: true,
    requiresEvidence: true,
    defaultRenewalDays: 365,
  },
  {
    key: 'privacy.consent_separation_implemented',
    category: 'administrative',
    section: '개인정보 처리단계별 통제',
    label: '필수/선택 동의 구분 및 항목별 명확한 고지 구현 여부',
    description: '개인정보보호법 제22조: 포괄 동의 금지, 최소 수집 원칙 준수',
    type: 'boolean',
    required: true,
    defaultValue: true,
  },
  {
    key: 'privacy.vendor_audit_completed',
    category: 'administrative',
    section: '개인정보 처리단계별 통제',
    label: '개인정보 수탁사 위탁계약 체결 및 연 1회 교육·점검 완료 여부',
    description: '개인정보보호법 제26조: 위탁 업무 내용 공개 및 수탁자 관리·감독',
    type: 'boolean',
    required: true,
    defaultValue: true,
    requiresEvidence: true,
    defaultRenewalDays: 365,
    visibleWhen: [{ fact: 'company.outsources_personal_info', op: '==', value: true }],
  },
  {
    key: 'privacy.auto_destruction_enabled',
    category: 'administrative',
    section: '개인정보 처리단계별 통제',
    label: '보유기간 경과 개인정보 지체 없는 파기(자동화/파기대장) 구현 여부',
    description: '개인정보보호법 제21조: 복구 불가능한 방법으로 5일 이내 파기 및 파기 기록 관리',
    type: 'boolean',
    required: true,
    defaultValue: true,
  },
  {
    key: 'privacy.cross_border_notice_implemented',
    category: 'administrative',
    section: '개인정보 처리단계별 통제',
    label: '개인정보 국외이전 법정 사항 고지 및 동의/적법근거 확보 여부',
    description: '개인정보보호법 제28조의8: 이전 국가·항목·시기·방법 및 거부 방법 고지',
    type: 'boolean',
    required: true,
    defaultValue: false,
    visibleWhen: [{ fact: 'company.cross_border_transfer', op: '==', value: true }],
  },
  ...EXTENDED_FACT_SCHEMA,
];

const FIELD_MAP = new Map(FACT_SCHEMA.map((f) => [f.key, f]));

export function getFactField(key: string): FactFieldDefinition | undefined {
  return FIELD_MAP.get(key);
}

export interface ValidationError {
  key: string;
  message: string;
}

export function validateFactValue(
  key: string,
  value: unknown,
): { valid: true; normalized: boolean | string | number | string[] | null } | { valid: false; error: string } {
  const field = FIELD_MAP.get(key);
  if (!field) {
    return { valid: false, error: `정의되지 않은 스키마 필드입니다: ${key}` };
  }

  if (value === null || value === undefined) {
    if (field.required) {
      return { valid: false, error: `필수 항목입니다: ${field.label}` };
    }
    return { valid: true, normalized: null };
  }

  switch (field.type) {
    case 'boolean': {
      if (typeof value !== 'boolean') {
        return { valid: false, error: `${field.label}은(는) true/false 값이어야 합니다.` };
      }
      return { valid: true, normalized: value };
    }
    case 'integer': {
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        return { valid: false, error: `${field.label}은(는) 정수여야 합니다.` };
      }
      if (field.min !== undefined && value < field.min) {
        return { valid: false, error: `${field.label}은(는) ${field.min} 이상이어야 합니다.` };
      }
      if (field.max !== undefined && value > field.max) {
        return { valid: false, error: `${field.label}은(는) ${field.max} 이하여야 합니다.` };
      }
      return { valid: true, normalized: value };
    }
    case 'number': {
      if (typeof value !== 'number' || Number.isNaN(value)) {
        return { valid: false, error: `${field.label}은(는) 숫자여야 합니다.` };
      }
      if (field.min !== undefined && value < field.min) {
        return { valid: false, error: `${field.label}은(는) ${field.min} 이상이어야 합니다.` };
      }
      if (field.max !== undefined && value > field.max) {
        return { valid: false, error: `${field.label}은(는) ${field.max} 이하여야 합니다.` };
      }
      return { valid: true, normalized: value };
    }
    case 'enum': {
      const allowed = new Set((field.options ?? []).map((o) => o.value));
      if (typeof value !== 'string' || !allowed.has(value)) {
        return {
          valid: false,
          error: `${field.label}은(는) 허용된 선택지(${Array.from(allowed).join(', ')}) 중 하나여야 합니다.`,
        };
      }
      return { valid: true, normalized: value };
    }
    case 'multi_select': {
      const allowed = new Set((field.options ?? []).map((o) => o.value));
      if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !allowed.has(v))) {
        return {
          valid: false,
          error: `${field.label}에 허용되지 않은 항목이 포함되어 있습니다.`,
        };
      }
      return { valid: true, normalized: Array.from(new Set(value)) };
    }
    case 'date': {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return { valid: false, error: `${field.label}은(는) YYYY-MM-DD 형식이어야 합니다.` };
      }
      return { valid: true, normalized: value };
    }
  }
}

function isoDaysAgo(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

export function createInitialPostureSnapshot(): PostureSnapshot {
  const now = new Date().toISOString();
  const facts: Record<string, FactEntry> = {};

  for (const field of FACT_SCHEMA) {
    facts[field.key] = {
      value: Array.isArray(field.defaultValue) ? [...field.defaultValue] : field.defaultValue,
      source: 'DEFAULT',
      collectedAt: now,
    };
  }

  // 현실적인 초기 증적 예시 (일부는 만료 임박 WARN 시연용으로 350일 전 승인)
  const evidences: Record<string, EvidenceRecord> = {
    'admin.ciso_cpo_designated': {
      id: 'ev-init-001',
      factKey: 'admin.ciso_cpo_designated',
      fileName: 'CISO_CPO_지정서_2026.pdf',
      documentType: 'APPOINTMENT_LETTER',
      approvedDate: isoDaysAgo(60),
      renewalCycleDays: 365,
      owner: '보안기획팀',
      sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      uploadedAt: now,
    },
    'admin.internal_management_plan_established': {
      id: 'ev-init-002',
      factKey: 'admin.internal_management_plan_established',
      fileName: '개인정보_내부관리계획_v2.3.pdf',
      documentType: 'SECURITY_POLICY',
      approvedDate: isoDaysAgo(350), // 15일 후 만료 예정 -> WARN 자동 감지 시연
      renewalCycleDays: 365,
      owner: '보안기획팀',
      sha256: '8f434346648f6b96df89dda901c5176b10a6d83961dd3c1ac88b59b2dc327aa4',
      uploadedAt: now,
    },
    'admin.asset_inventory_maintained': {
      id: 'ev-init-003',
      factKey: 'admin.asset_inventory_maintained',
      fileName: '정보자산목록_및_개인정보흐름표_2026.xlsx',
      documentType: 'ASSET_INVENTORY',
      approvedDate: isoDaysAgo(90),
      renewalCycleDays: 365,
      owner: '인프라운영팀',
      sha256: '2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae',
      uploadedAt: now,
    },
    'admin.risk_assessment_completed': {
      id: 'ev-init-004',
      factKey: 'admin.risk_assessment_completed',
      fileName: '2026_정보보호_위험평가_보고서.pdf',
      documentType: 'RISK_ASSESSMENT',
      approvedDate: isoDaysAgo(120),
      renewalCycleDays: 365,
      owner: '보안기획팀',
      sha256: '4e07408562bedb8b60ce05c1decfe3ad16b72230967de01f640b7e4729b49fce',
      uploadedAt: now,
    },
    'admin.security_training_completion_rate': {
      id: 'ev-init-005',
      factKey: 'admin.security_training_completion_rate',
      fileName: '2026_전사_보안교육_이수대장.xlsx',
      documentType: 'TRAINING_LOG',
      approvedDate: isoDaysAgo(45),
      renewalCycleDays: 365,
      owner: '인사/보안팀',
      sha256: '6b86b273ff34fce19d6b804eff5a3f5747ada4eaa22f1d49c01e52ddb7875b4b',
      uploadedAt: now,
    },
    'privacy.policy_published_and_updated': {
      id: 'ev-init-006',
      factKey: 'privacy.policy_published_and_updated',
      fileName: '개인정보처리방침_게시증적_2026.pdf',
      documentType: 'PRIVACY_POLICY',
      approvedDate: isoDaysAgo(100),
      renewalCycleDays: 365,
      owner: '법무/개인정보팀',
      sha256: 'd4735e3a265e16eee03f59718b9b5d03019c07d8b6c51f90da3a666eec13ab35',
      uploadedAt: now,
    },
    'privacy.vendor_audit_completed': {
      id: 'ev-init-007',
      factKey: 'privacy.vendor_audit_completed',
      fileName: '수탁사_정기점검_및_교육결과서_2026.pdf',
      documentType: 'VENDOR_AUDIT',
      approvedDate: isoDaysAgo(140),
      renewalCycleDays: 365,
      owner: '개인정보팀',
      sha256: '4b227777d4dd1fc61c6f884f48641d02b4d121d3fd328cb08b5531fcacdabf8a',
      uploadedAt: now,
    },
  };

  return {
    id: 'posture-initial-001',
    companyName: '(주)샘플테크 (AuditPulse 데모)',
    createdAt: now,
    updatedAt: now,
    facts,
    evidences,
  };
}

export function validatePosturePatch(
  patch: Record<string, unknown>,
  source: InputSource,
): { updates: Record<string, FactEntry>; errors: ValidationError[] } {
  const now = new Date().toISOString();
  const updates: Record<string, FactEntry> = {};
  const errors: ValidationError[] = [];

  for (const [key, rawValue] of Object.entries(patch)) {
    const result = validateFactValue(key, rawValue);
    if (!result.valid) {
      errors.push({ key, message: result.error });
    } else {
      updates[key] = {
        value: result.normalized,
        source,
        collectedAt: now,
      };
    }
  }

  return { updates, errors };
}
