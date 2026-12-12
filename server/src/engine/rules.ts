import type { EvaluationRule } from '../types.js';
import { EXTENDED_RULES } from './extendedControls.js';

export const INITIAL_RULESET_VERSION = '2026.4.0';

export const INITIAL_RULES: EvaluationRule[] = [
  // =========================================================================
  // 1. 관리체계 수립 및 운영
  // =========================================================================
  {
    ruleId: 'RULE-MGMT-001',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '1. 관리체계 수립 및 운영',
    ismspControlCode: '1.1.2',
    ismspControlName: '최고책임자의 지정',
    title: '정보보호 최고책임자(CISO) 및 개인정보 보호책임자(CPO) 공식 지정',
    severity: 'CRITICAL',
    lawReferences: [
      {
        lawId: 'LAW-PIPA',
        lawName: '개인정보 보호법',
        article: '제31조 제1항',
        effectiveDate: '2026-09-11',
        summary: '개인정보처리자는 개인정보 처리 업무를 총괄하는 개인정보 보호책임자를 지정하여야 한다.',
      },
      {
        lawId: 'LAW-ICNA',
        lawName: '정보통신망법',
        article: '제45조의3 제1항',
        effectiveDate: '2026-10-02',
        summary: '정보보호 최고책임자(CISO) 지정 및 신고 의무.',
      },
    ],
    evaluation: {
      all: [{ fact: 'admin.ciso_cpo_designated', op: '==', value: true }],
    },
    evidenceRequirement: {
      factKey: 'admin.ciso_cpo_designated',
      maxAgeDays: 365,
      warnBeforeDays: 30,
      description: 'CISO/CPO 임명장 또는 공식 지정 문서',
    },
    remediation: {
      title: 'CISO/CPO 공식 지정 및 임명 증적 등록',
      action: '경영진 결재를 통해 정보보호 최고책임자(CISO)와 개인정보 보호책임자(CPO)를 공식 지정하고 지정서 증적을 등록하십시오.',
    },
  },
  {
    ruleId: 'RULE-MGMT-002',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '1. 관리체계 수립 및 운영',
    ismspControlCode: '1.1.5',
    ismspControlName: '정책 수립',
    title: '개인정보 내부관리계획 수립 및 연 1회 정기 검토',
    severity: 'CRITICAL',
    lawReferences: [
      {
        lawId: 'LAW-PIPA',
        lawName: '개인정보 보호법',
        article: '제29조',
        effectiveDate: '2026-09-11',
        summary: '개인정보의 안전성 확보에 필요한 관리적·기술적·물리적 조치(내부관리계획 수립·시행).',
      },
      {
        lawId: 'LAW-SAFE',
        lawName: '개인정보의 안전성 확보조치 기준',
        article: '제4조',
        effectiveDate: '2026-07-01',
        summary: '내부관리계획의 수립·시행 및 연 1회 이상 이행 실태 점검·검토.',
      },
    ],
    evaluation: {
      all: [{ fact: 'admin.internal_management_plan_established', op: '==', value: true }],
    },
    evidenceRequirement: {
      factKey: 'admin.internal_management_plan_established',
      maxAgeDays: 365,
      warnBeforeDays: 30,
      description: '승인된 개인정보 내부관리계획서 (연 1회 검토 필수)',
    },
    remediation: {
      title: '내부관리계획 수립·개정 및 연간 검토 승인',
      action: '법정 필수 항목을 포함한 내부관리계획을 수립·개정하고 CPO 승인을 받아 최신 증적을 등록하십시오.',
    },
  },
  {
    ruleId: 'RULE-MGMT-003',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '1. 관리체계 수립 및 운영',
    ismspControlCode: '1.2.1',
    ismspControlName: '정보자산 식별',
    title: '정보자산 목록 및 개인정보 흐름표 최신화',
    severity: 'HIGH',
    lawReferences: [
      {
        lawId: 'LAW-ISMSP',
        lawName: 'ISMS-P 인증 등에 관한 고시',
        article: '별표 7 (1.2.1)',
        effectiveDate: '2024-07-24',
        summary: '조직의 업무 특성에 따라 정보자산을 식별·분류하고 중요도를 산정하여 관리.',
      },
    ],
    evaluation: {
      all: [{ fact: 'admin.asset_inventory_maintained', op: '==', value: true }],
    },
    evidenceRequirement: {
      factKey: 'admin.asset_inventory_maintained',
      maxAgeDays: 365,
      warnBeforeDays: 30,
      description: '최신 정보자산 목록 및 개인정보 처리 흐름표',
    },
    remediation: {
      title: '정보자산 대장 및 개인정보 흐름표 갱신',
      action: '서버, DB, SaaS, 개인정보처리시스템 자산을 전수 식별하고 개인정보 흐름표를 최신화하십시오.',
    },
  },
  {
    ruleId: 'RULE-MGMT-004',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '1. 관리체계 수립 및 운영',
    ismspControlCode: '1.2.3',
    ismspControlName: '위험 평가',
    title: '연 1회 이상 정기 위험평가 및 보호대책 수립',
    severity: 'HIGH',
    lawReferences: [
      {
        lawId: 'LAW-ISMSP',
        lawName: 'ISMS-P 인증 등에 관한 고시',
        article: '별표 7 (1.2.3)',
        effectiveDate: '2024-07-24',
        summary: '위험평가 방법론에 따라 연 1회 이상 위험평가를 수행하고 수용가능 위험수준을 초과하는 위험에 보호대책을 수립.',
      },
    ],
    evaluation: {
      all: [{ fact: 'admin.risk_assessment_completed', op: '==', value: true }],
    },
    evidenceRequirement: {
      factKey: 'admin.risk_assessment_completed',
      maxAgeDays: 365,
      warnBeforeDays: 30,
      description: '위험평가 보고서 및 정보보호 대책 이행계획서',
    },
    remediation: {
      title: '정기 위험평가 수행 및 경영진 승인',
      action: '자산·위협·취약점 기반 위험평가를 수행하고 도출된 위험에 대한 보호대책 이행계획을 수립하십시오.',
    },
  },
  {
    ruleId: 'RULE-MGMT-005',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.2.4',
    ismspControlName: '인식제고 및 교육훈련',
    title: '전 임직원 정보보호·개인정보 정기 교육 이수율 95% 이상',
    severity: 'MEDIUM',
    lawReferences: [
      {
        lawId: 'LAW-PIPA',
        lawName: '개인정보 보호법',
        article: '제28조 제2항',
        effectiveDate: '2026-09-11',
        summary: '개인정보처리자는 개인정보취급자에 대하여 정기적으로 필요한 교육을 실시하여야 한다.',
      },
    ],
    evaluation: {
      all: [{ fact: 'admin.security_training_completion_rate', op: '>=', value: 95 }],
    },
    evidenceRequirement: {
      factKey: 'admin.security_training_completion_rate',
      maxAgeDays: 365,
      warnBeforeDays: 30,
      description: '연간 보안·개인정보 교육 결과보고서 및 이수 대장',
    },
    remediation: {
      title: '미이수자 보충 교육 실시 및 이수율 95% 이상 달성',
      action: '전 임직원 및 개인정보취급자를 대상으로 정기 교육을 완료하고 이수 증적을 업로드하십시오.',
    },
  },
  {
    ruleId: 'RULE-MGMT-006',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '1. 관리체계 수립 및 운영',
    ismspControlCode: '1.4.2',
    ismspControlName: '관리체계 점검',
    title: '독립적인 내부감사 연 1회 이상 수행',
    severity: 'HIGH',
    lawReferences: [
      {
        lawId: 'LAW-ISMSP',
        lawName: 'ISMS-P 인증 등에 관한 고시',
        article: '별표 7 (1.4.2)',
        effectiveDate: '2024-07-24',
        summary: '객관성과 독립성이 보장된 인력이 연 1회 이상 관리체계 내부감사를 수행하고 결함을 보완 조치.',
      },
    ],
    evaluation: {
      all: [{ fact: 'admin.internal_audit_completed', op: '==', value: true }],
    },
    evidenceRequirement: {
      factKey: 'admin.internal_audit_completed',
      maxAgeDays: 365,
      warnBeforeDays: 30,
      description: '내부감사 계획서·결과보고서 및 시정조치 완료 증적',
    },
    remediation: {
      title: 'ISMS-P 내부감사 실시 및 경영진 보고',
      action: '독립된 감사 인력을 지정해 연 1회 내부감사를 수행하고 결함 보완조치 결과 및 증적을 등록하십시오.',
    },
  },

  // =========================================================================
  // 2. 보호대책 요구사항
  // =========================================================================
  {
    ruleId: 'RULE-TECH-001',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.5.3',
    ismspControlName: '사용자 인증',
    title: '관리자 및 개인정보처리시스템 다중인증(MFA) 의무 적용',
    severity: 'CRITICAL',
    lawReferences: [
      {
        lawId: 'LAW-SAFE',
        lawName: '개인정보의 안전성 확보조치 기준',
        article: '제6조 제2항',
        effectiveDate: '2026-07-01',
        summary: '정보통신망을 통해 외부에서 개인정보처리시스템에 접속 시 인증서·보안토큰·일회용 비밀번호 등 안전한 인증수단 적용.',
      },
    ],
    evaluation: {
      all: [{ fact: 'tech.admin_mfa_enabled', op: '==', value: true }],
    },
    remediation: {
      title: '관리자 콘솔 및 개인정보처리시스템 MFA 강제 활성화',
      action: 'AWS IAM/IdP 및 사내 어드민 계정에 OTP/WebAuthn 기반 다중인증(MFA)을 의무 적용하십시오.',
    },
  },
  {
    ruleId: 'RULE-TECH-002',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.5.4',
    ismspControlName: '비밀번호 관리',
    title: '안전한 비밀번호 작성규칙 적용 (3종 8자리 또는 2종 10자리 이상)',
    severity: 'HIGH',
    lawReferences: [
      {
        lawId: 'LAW-SAFE',
        lawName: '개인정보의 안전성 확보조치 기준',
        article: '제5조 제4항',
        effectiveDate: '2026-07-01',
        summary: '개인정보취급자 또는 정보주체가 안전한 비밀번호를 설정하여 이행할 수 있도록 작성규칙 수립·적용.',
      },
    ],
    evaluation: {
      any: [
        { fact: 'tech.password_min_length', op: '>=', value: 10 },
        { fact: 'tech.password_complexity_types', op: '>=', value: 3 },
      ],
      all: [
        { fact: 'tech.password_min_length', op: '>=', value: 8 },
        { fact: 'tech.password_complexity_types', op: '>=', value: 2 },
      ],
    },
    remediation: {
      title: '비밀번호 정책 강화',
      action: '시스템 인증 정책에서 비밀번호 최소 길이를 8자리 이상(3종 조합) 또는 10자리 이상(2종 조합)으로 강제하십시오.',
    },
  },
  {
    ruleId: 'RULE-TECH-003',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.5.6',
    ismspControlName: '접근권한 검토',
    title: '접근권한 정기 검토(180일 이내) 및 퇴사자 24시간 이내 권한 회수',
    severity: 'HIGH',
    lawReferences: [
      {
        lawId: 'LAW-SAFE',
        lawName: '개인정보의 안전성 확보조치 기준',
        article: '제5조 제1항~제2항',
        effectiveDate: '2026-07-01',
        summary: '업무 수행에 필요한 최소한의 범위로 접근권한을 차등 부여하고, 전보·퇴직 시 지체 없이 변경·말소.',
      },
    ],
    evaluation: {
      all: [
        { fact: 'tech.access_rights_review_interval_days', op: '<=', value: 180 },
        { fact: 'tech.terminated_account_revoked_within_hours', op: '<=', value: 24 },
      ],
    },
    remediation: {
      title: '접근권한 반기 검토 및 퇴사자 즉시 회수 절차 구축',
      action: '접근권한 검토 주기를 180일 이하로 설정하고 HR 퇴사 이벤트와 연계해 24시간 이내 계정을 회수하십시오.',
    },
  },
  {
    ruleId: 'RULE-TECH-004A',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.9.4',
    ismspControlName: '로그 및 접속기록 관리',
    title: '접속기록 2년(730일) 이상 보관 (5만 명 이상 또는 고유식별·민감정보 처리 기업)',
    severity: 'CRITICAL',
    lawReferences: [
      {
        lawId: 'LAW-SAFE',
        lawName: '개인정보의 안전성 확보조치 기준',
        article: '제8조 제1항 단서',
        effectiveDate: '2026-07-01',
        summary: '5만 명 이상의 정보주체에 관하여 개인정보를 처리하거나 고유식별정보·민감정보를 처리하는 경우 접속기록을 2년 이상 보관·관리.',
      },
    ],
    applicability: {
      any: [
        { fact: 'company.personal_info_records_count', op: '>=', value: 50000 },
        { fact: 'company.processes_unique_id', op: '==', value: true },
        { fact: 'company.processes_sensitive_info', op: '==', value: true },
      ],
    },
    evaluation: {
      all: [{ fact: 'tech.access_log_retention_days', op: '>=', value: 730 }],
    },
    remediation: {
      title: '개인정보처리시스템 접속기록 보관기간 730일(2년) 이상으로 상향',
      action: '귀사는 5만 명 이상 또는 고유식별/민감정보 처리 기업에 해당하므로, 접속기록 보관기간을 최소 730일 이상으로 설정하고 위변조 방지 저장소에 보관하십시오.',
    },
  },
  {
    ruleId: 'RULE-TECH-004B',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.9.4',
    ismspControlName: '로그 및 접속기록 관리',
    title: '접속기록 1년(365일) 이상 보관 (일반 기준 대상 기업)',
    severity: 'HIGH',
    lawReferences: [
      {
        lawId: 'LAW-SAFE',
        lawName: '개인정보의 안전성 확보조치 기준',
        article: '제8조 제1항 본문',
        effectiveDate: '2026-07-01',
        summary: '개인정보처리시스템에 접속한 기록을 최소 1년 이상 보관·관리.',
      },
    ],
    applicability: {
      all: [
        { fact: 'company.personal_info_records_count', op: '<', value: 50000 },
        { fact: 'company.processes_unique_id', op: '==', value: false },
        { fact: 'company.processes_sensitive_info', op: '==', value: false },
      ],
    },
    evaluation: {
      all: [{ fact: 'tech.access_log_retention_days', op: '>=', value: 365 }],
    },
    remediation: {
      title: '접속기록 보관기간 365일(1년) 이상 확보',
      action: '개인정보처리시스템 접속기록(ID, 일시, IP, 수행업무, 정보주체 정보)을 최소 365일 이상 보관하도록 로그 정책을 변경하십시오.',
    },
  },
  {
    ruleId: 'RULE-TECH-005',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.9.5',
    ismspControlName: '로그 및 접속기록 점검',
    title: '접속기록 월 1회 이상 정기 점검 체계 운영',
    severity: 'HIGH',
    lawReferences: [
      {
        lawId: 'LAW-SAFE',
        lawName: '개인정보의 안전성 확보조치 기준',
        article: '제8조 제2항',
        effectiveDate: '2026-07-01',
        summary: '접속기록을 월 1회 이상 점검하고 개인정보 다운로드 사유 확인 등 이상행위를 탐지·대응.',
      },
    ],
    evaluation: {
      all: [{ fact: 'tech.access_log_monthly_audit_enabled', op: '==', value: true }],
    },
    remediation: {
      title: '접속기록 월간 정기 점검 프로세스 구축',
      action: '매월 1회 이상 대량 조회·다운로드 등 이상 접속기록을 점검하고 점검 대장을 보관하십시오.',
    },
  },
  {
    ruleId: 'RULE-TECH-006',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.7.1',
    ismspControlName: '암호정책 적용',
    title: '비밀번호 일방향 암호화 저장 필수 적용',
    severity: 'CRITICAL',
    lawReferences: [
      {
        lawId: 'LAW-SAFE',
        lawName: '개인정보의 안전성 확보조치 기준',
        article: '제7조 제1항',
        effectiveDate: '2026-07-01',
        summary: '비밀번호는 복호화되지 아니하도록 일방향 암호화하여 저장하여야 한다.',
      },
    ],
    evaluation: {
      all: [{ fact: 'tech.encrypted_fields', op: 'contains_all', value: ['PASSWORD_HASH'] }],
    },
    remediation: {
      title: '비밀번호 일방향 해시 암호화(bcrypt/Argon2/PBKDF2) 적용',
      action: '모든 사용자 및 관리자 비밀번호를 안전한 솔트(Salt)가 적용된 일방향 해시 알고리즘으로 저장하십시오.',
    },
  },
  {
    ruleId: 'RULE-TECH-007',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.7.2',
    ismspControlName: '암호키 관리 및 고유식별정보 암호화',
    title: '고유식별정보 저장 암호화 적용 (고유식별정보 처리 기업)',
    severity: 'CRITICAL',
    lawReferences: [
      {
        lawId: 'LAW-PIPA',
        lawName: '개인정보 보호법',
        article: '제24조 제3항',
        effectiveDate: '2026-09-11',
        summary: '고유식별정보를 처리하는 경우 분실·도난·유출·위조·변조 또는 훼손되지 않도록 암호화 등 안전성 확보조치 이행.',
      },
      {
        lawId: 'LAW-SAFE',
        lawName: '개인정보의 안전성 확보조치 기준',
        article: '제7조 제1항~제2항',
        effectiveDate: '2026-07-01',
        summary: '고유식별정보, 계좌번호, 바이오정보는 안전한 암호알고리즘으로 암호화하여 저장.',
      },
    ],
    applicability: {
      all: [{ fact: 'company.processes_unique_id', op: '==', value: true }],
    },
    evaluation: {
      all: [{ fact: 'tech.encrypted_fields', op: 'contains_all', value: ['UNIQUE_ID'] }],
    },
    remediation: {
      title: '고유식별정보 DB/스토리지 암호화 즉시 적용',
      action: '주민등록번호 등 고유식별정보 컬럼 및 백업 파일에 검증된 암호알고리즘(AES-256/ARIA 등) 암호화를 적용하십시오.',
    },
  },
  {
    ruleId: 'RULE-TECH-008',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.7.1',
    ismspControlName: '암호정책 적용 (전송구간)',
    title: '전송구간 TLS 1.2 이상 암호화 프로토콜 적용',
    severity: 'CRITICAL',
    lawReferences: [
      {
        lawId: 'LAW-SAFE',
        lawName: '개인정보의 안전성 확보조치 기준',
        article: '제7조 제4항',
        effectiveDate: '2026-07-01',
        summary: '정보통신망을 통하여 개인정보 및 인증정보를 송수신할 때에는 안전한 보안서버 구축 등의 조치로 암호화.',
      },
    ],
    evaluation: {
      all: [{ fact: 'tech.tls_min_version', op: 'in', value: ['TLS_1_2', 'TLS_1_3'] }],
    },
    remediation: {
      title: 'TLS 1.2/1.3 강제 및 취약 프로토콜 비활성화',
      action: '로드밸런서 및 웹서버에서 HTTP/TLS 1.0/1.1을 차단하고 TLS 1.2 이상만 허용하도록 구성하십시오.',
    },
  },
  {
    ruleId: 'RULE-TECH-009',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.10.2',
    ismspControlName: '클라우드 보안',
    title: '클라우드 오브젝트 스토리지 퍼블릭 접근 차단 정책 활성화',
    severity: 'CRITICAL',
    lawReferences: [
      {
        lawId: 'LAW-SAFE',
        lawName: '개인정보의 안전성 확보조치 기준',
        article: '제6조 제1항',
        effectiveDate: '2026-07-01',
        summary: '정보통신망을 통한 불법적인 접근 및 침해사고 방지를 위한 접근통제 조치.',
      },
    ],
    applicability: {
      all: [{ fact: 'company.uses_cloud', op: '==', value: true }],
    },
    evaluation: {
      all: [{ fact: 'tech.cloud_public_storage_blocked', op: '==', value: true }],
    },
    remediation: {
      title: '클라우드 스토리지 Block Public Access 활성화',
      action: 'AWS S3 등 클라우드 스토리지 계정 수준에서 Block Public Access를 활성화하고 불필요한 공개 버킷을 차단하십시오.',
    },
  },
  {
    ruleId: 'RULE-TECH-010',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.11.2',
    ismspControlName: '취약점 점검 및 조치',
    title: '주요 정보자산 연 1회(365일) 이상 정기 취약점 점검 수행',
    severity: 'HIGH',
    lawReferences: [
      {
        lawId: 'LAW-SAFE',
        lawName: '개인정보의 안전성 확보조치 기준',
        article: '제6조 제4항',
        effectiveDate: '2026-07-01',
        summary: '웹 취약점 점검 등 보안 취약점을 정기적으로 점검·보완.',
      },
    ],
    evaluation: {
      all: [{ fact: 'tech.vulnerability_scan_interval_days', op: '<=', value: 365 }],
    },
    remediation: {
      title: '정기 보안 취약점 점검(웹/서버/DB/클라우드) 수립 및 수행',
      action: '최소 연 1회(권장 반기 1회) 취약점 진단 일정을 수립하고 발견된 고위험 취약점을 조치하십시오.',
    },
  },
  {
    ruleId: 'RULE-TECH-011',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.9.3',
    ismspControlName: '백업 및 복구관리',
    title: '정기 백업 및 365일 이내 복구 테스트 완료',
    severity: 'MEDIUM',
    lawReferences: [
      {
        lawId: 'LAW-ISMSP',
        lawName: 'ISMS-P 인증 등에 관한 고시',
        article: '별표 7 (2.9.3)',
        effectiveDate: '2024-07-24',
        summary: '시스템 및 데이터 가용성 보장을 위한 백업 절차 수립 및 정기적 복구 테스트 수행.',
      },
    ],
    evaluation: {
      all: [{ fact: 'tech.backup_recovery_tested_within_days', op: '<=', value: 365 }],
    },
    remediation: {
      title: '백업 데이터 복구 훈련 실시 및 결과 기록',
      action: '연 1회 이상 실제 복구 테스트를 수행하고 복구 소요시간(RTO) 및 무결성을 검증하십시오.',
    },
  },
  {
    ruleId: 'RULE-TECH-012',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.10.9',
    ismspControlName: '악성코드 통제',
    title: '악성코드 방지(백신/EDR) 자동 업데이트 및 실시간 감시 유지',
    severity: 'MEDIUM',
    lawReferences: [
      {
        lawId: 'LAW-SAFE',
        lawName: '개인정보의 안전성 확보조치 기준',
        article: '제9조',
        effectiveDate: '2026-07-01',
        summary: '악성프로그램 등을 방지·치료할 수 있는 보안 프로그램을 설치·운영하고 주기적으로 갱신·점검.',
      },
    ],
    evaluation: {
      all: [{ fact: 'tech.antimalware_auto_update', op: '==', value: true }],
    },
    remediation: {
      title: '백신/EDR 자동 업데이트 정책 강제',
      action: '전사 단말 및 개인정보처리시스템에 악성코드 방지 솔루션을 배포하고 자동 업데이트를 활성화하십시오.',
    },
  },

  // =========================================================================
  // 3. 개인정보 처리단계별 요구사항
  // =========================================================================
  {
    ruleId: 'RULE-PRIV-001',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '3. 개인정보 처리단계별 요구사항',
    ismspControlCode: '3.5.1',
    ismspControlName: '개인정보 처리방침 공개',
    title: '개인정보 처리방침 공개 및 최신화 유지',
    severity: 'HIGH',
    lawReferences: [
      {
        lawId: 'LAW-PIPA',
        lawName: '개인정보 보호법',
        article: '제30조',
        effectiveDate: '2026-09-11',
        summary: '개인정보 처리방침을 수립하고 정보주체가 쉽게 확인할 수 있도록 인터넷 홈페이지 등에 지속 공개.',
      },
    ],
    evaluation: {
      all: [{ fact: 'privacy.policy_published_and_updated', op: '==', value: true }],
    },
    evidenceRequirement: {
      factKey: 'privacy.policy_published_and_updated',
      maxAgeDays: 365,
      warnBeforeDays: 30,
      description: '개인정보 처리방침 최신본 및 홈페이지 게시 증적',
    },
    remediation: {
      title: '개인정보 처리방침 정비 및 첫 화면 공개',
      action: '법정 기재사항(처리목적, 보유기간, 위탁현황, CPO 연락처 등)을 최신화해 서비스 첫 화면에 공개하십시오.',
    },
  },
  {
    ruleId: 'RULE-PRIV-002',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '3. 개인정보 처리단계별 요구사항',
    ismspControlCode: '3.1.1',
    ismspControlName: '개인정보 수집·이용',
    title: '필수/선택 동의 구분 및 명확한 고지 절차 구현',
    severity: 'HIGH',
    lawReferences: [
      {
        lawId: 'LAW-PIPA',
        lawName: '개인정보 보호법',
        article: '제22조',
        effectiveDate: '2026-09-11',
        summary: '각각의 동의 사항을 구분하여 정보주체가 이를 명확하게 인지할 수 있도록 알리고 동의를 받아야 함.',
      },
    ],
    evaluation: {
      all: [{ fact: 'privacy.consent_separation_implemented', op: '==', value: true }],
    },
    remediation: {
      title: '회원가입/수집 UI 필수·선택 동의 분리',
      action: '포괄 동의를 제거하고 필수 항목과 선택 항목(마케팅 등)을 명확히 분리해 개별 동의를 받도록 UI를 수정하십시오.',
    },
  },
  {
    ruleId: 'RULE-PRIV-003',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '3. 개인정보 처리단계별 요구사항',
    ismspControlCode: '3.3.2',
    ismspControlName: '업무 위탁에 따른 관리·감독',
    title: '개인정보 수탁사 위탁계약 및 연 1회 교육·점검 완료 (위탁 기업)',
    severity: 'HIGH',
    lawReferences: [
      {
        lawId: 'LAW-PIPA',
        lawName: '개인정보 보호법',
        article: '제26조 제1항~제4항',
        effectiveDate: '2026-09-11',
        summary: '개인정보 처리업무 위탁 시 문서에 의한 계약 체결, 위탁 내용 공개 및 수탁자에 대한 교육·감독 의무.',
      },
    ],
    applicability: {
      all: [{ fact: 'company.outsources_personal_info', op: '==', value: true }],
    },
    evaluation: {
      all: [{ fact: 'privacy.vendor_audit_completed', op: '==', value: true }],
    },
    evidenceRequirement: {
      factKey: 'privacy.vendor_audit_completed',
      maxAgeDays: 365,
      warnBeforeDays: 30,
      description: '수탁사 위탁계약서 및 연간 교육·점검 결과 보고서',
    },
    remediation: {
      title: '수탁사 관리·감독 점검 및 교육 이행',
      action: '모든 개인정보 수탁사와 법정 위탁계약서를 체결하고 연 1회 이상 보안 교육 및 처리현황 점검을 완료하십시오.',
    },
  },
  {
    ruleId: 'RULE-PRIV-004',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '3. 개인정보 처리단계별 요구사항',
    ismspControlCode: '3.4.1',
    ismspControlName: '개인정보 파기',
    title: '보유기간 경과 개인정보 지체 없는 파기 및 기록 관리',
    severity: 'CRITICAL',
    lawReferences: [
      {
        lawId: 'LAW-PIPA',
        lawName: '개인정보 보호법',
        article: '제21조',
        effectiveDate: '2026-09-11',
        summary: '보유기간의 경과, 처리 목적 달성 등 불필요해진 개인정보는 지체 없이 복구 불가능한 방법으로 파기.',
      },
    ],
    evaluation: {
      all: [{ fact: 'privacy.auto_destruction_enabled', op: '==', value: true }],
    },
    remediation: {
      title: '보유기간 만료 자동 파기 배치 및 파기대장 구축',
      action: '회원 탈퇴·보유기간 만료 데이터를 5일 이내 자동 영구 삭제하는 배치를 구축하고 파기 이력을 보관하십시오.',
    },
  },
  {
    ruleId: 'RULE-PRIV-005',
    version: '2026.1',
    status: 'ACTIVE',
    domain: '3. 개인정보 처리단계별 요구사항',
    ismspControlCode: '3.3.4',
    ismspControlName: '개인정보 국외 이전',
    title: '개인정보 국외이전 고지·동의 및 적법 근거 확보 (국외이전 기업)',
    severity: 'HIGH',
    lawReferences: [
      {
        lawId: 'LAW-PIPA',
        lawName: '개인정보 보호법',
        article: '제28조의8',
        effectiveDate: '2026-09-11',
        summary: '개인정보를 국외로 제공·위탁·보관하는 경우 법정 요건(별도 동의, 계약 체결·처리방침 공개 등) 충족 의무.',
      },
    ],
    applicability: {
      all: [{ fact: 'company.cross_border_transfer', op: '==', value: true }],
    },
    evaluation: {
      all: [{ fact: 'privacy.cross_border_notice_implemented', op: '==', value: true }],
    },
    remediation: {
      title: '국외이전 법정 고지 및 적법근거(동의/처리방침 공개) 반영',
      action: '이전되는 항목, 이전 국가, 시기 및 방법, 이전받는 자, 거부 방법을 고지하고 적법한 이전 근거를 확보하십시오.',
    },
  },

  // =========================================================================
  // 4. 자동 수집 확장 항목 (공식 ISMS-P 101개 통제항목 코드 매핑 완료)
  // =========================================================================
  {
    ruleId: 'RULE-TECH-013',
    version: '2026.3',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.6.1',
    ismspControlName: '네트워크 접근',
    title: '관리·DB 포트를 인터넷 전체(0.0.0.0/0)에 개방하지 않음',
    severity: 'CRITICAL',
    lawReferences: [
      {
        lawId: 'LAW-SAFE',
        lawName: '개인정보의 안전성 확보조치 기준',
        article: '제6조 제1항',
        effectiveDate: '2026-07-01',
        summary: '정보통신망을 통한 불법적인 접근 및 침해사고 방지를 위해 접근통제 및 불필요한 포트 개방 차단.',
      },
    ],
    applicability: {
      all: [{ fact: 'company.uses_cloud', op: '==', value: true }],
    },
    evaluation: {
      all: [{ fact: 'tech.admin_ports_restricted', op: '==', value: true }],
    },
    remediation: {
      title: '보안그룹의 관리·DB 포트 전체 개방 제거',
      action: 'SSH/RDP/DB 포트의 0.0.0.0/0 및 ::/0 인바운드 규칙을 제거하고 VPN·배스천·허용 IP 대역으로 제한하십시오.',
    },
  },
  {
    ruleId: 'RULE-TECH-014',
    version: '2026.3',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.7.1',
    ismspControlName: '암호정책 적용',
    title: '클라우드 디스크(EBS)·DB(RDS) 저장 시 암호화 적용',
    severity: 'HIGH',
    lawReferences: [
      {
        lawId: 'LAW-SAFE',
        lawName: '개인정보의 안전성 확보조치 기준',
        article: '제7조 제1항',
        effectiveDate: '2026-07-01',
        summary: '개인정보 및 중요정보는 안전한 암호알고리즘으로 암호화하여 저장하여야 한다.',
      },
    ],
    applicability: {
      all: [{ fact: 'company.uses_cloud', op: '==', value: true }],
    },
    evaluation: {
      all: [{ fact: 'tech.cloud_volumes_encrypted', op: '==', value: true }],
    },
    remediation: {
      title: '미암호화 EBS/RDS 리소스 암호화',
      action: 'EBS 기본 암호화를 활성화하고, 미암호화 볼륨·RDS 인스턴스는 암호화 스냅샷 복원 방식으로 전환하십시오.',
    },
  },
  {
    ruleId: 'RULE-TECH-015',
    version: '2026.3',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.7.2',
    ismspControlName: '암호키 관리',
    title: 'KMS 고객관리형 키 자동 교체(로테이션) 적용',
    severity: 'MEDIUM',
    lawReferences: [
      {
        lawId: 'LAW-ISMSP',
        lawName: 'ISMS-P 인증 등에 관한 고시',
        article: '별표 7 (2.7.2)',
        effectiveDate: '2024-07-24',
        summary: '암호키의 생성·이용·보관·배포·교체·파기에 대한 안전한 절차를 수립·이행하여야 한다.',
      },
    ],
    applicability: {
      all: [{ fact: 'company.uses_cloud', op: '==', value: true }],
    },
    evaluation: {
      all: [{ fact: 'tech.kms_key_rotation_enabled', op: '==', value: true }],
    },
    remediation: {
      title: 'KMS 키 자동 교체 활성화',
      action: '고객관리형 대칭키에 대해 자동 키 교체를 활성화하십시오.',
    },
  },
  {
    ruleId: 'RULE-TECH-016',
    version: '2026.3',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.5.1',
    ismspControlName: '사용자 계정 관리',
    title: '활성 자격증명 미사용 90일 이내 (내부 기준, 조정 가능)',
    severity: 'HIGH',
    lawReferences: [
      {
        lawId: 'LAW-SAFE',
        lawName: '개인정보의 안전성 확보조치 기준',
        article: '제5조 제1항',
        effectiveDate: '2026-07-01',
        summary: '업무 수행에 필요한 최소한의 범위로 접근권한을 부여하고 불필요·장기 미사용 계정을 적시 말소.',
      },
    ],
    applicability: {
      all: [{ fact: 'company.uses_cloud', op: '==', value: true }],
    },
    evaluation: {
      all: [{ fact: 'tech.unused_credential_max_days', op: '<=', value: 90 }],
    },
    remediation: {
      title: '장기 미사용 자격증명 비활성화',
      action: '90일 이상 사용 이력이 없는 IAM 콘솔 비밀번호·액세스 키를 비활성화하거나 삭제하십시오. (임계값은 내부 정책에 맞게 조정 가능)',
    },
  },
  {
    ruleId: 'RULE-TECH-017',
    version: '2026.3',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.5.5',
    ismspControlName: '특수 계정 및 권한 관리',
    title: 'IAM 액세스 키 사용 기간 90일 이내 (내부 기준, 조정 가능)',
    severity: 'MEDIUM',
    lawReferences: [
      {
        lawId: 'LAW-ISMSP',
        lawName: 'ISMS-P 인증 등에 관한 고시',
        article: '별표 7 (2.5.5)',
        effectiveDate: '2024-07-24',
        summary: '관리자·API 키 등 특수 계정 및 인증수단은 최소화하고 주기적으로 교체·통제하여야 한다.',
      },
    ],
    applicability: {
      all: [{ fact: 'company.uses_cloud', op: '==', value: true }],
    },
    evaluation: {
      all: [{ fact: 'tech.iam_access_key_max_age_days', op: '<=', value: 90 }],
    },
    remediation: {
      title: 'IAM 액세스 키 교체',
      action: '90일 이상 교체되지 않은 액세스 키를 교체하고, 가능하면 장기 키 대신 IAM Role을 사용하십시오. (임계값은 내부 정책에 맞게 조정 가능)',
    },
  },
  {
    ruleId: 'RULE-TECH-018',
    version: '2026.3',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.11.3',
    ismspControlName: '이상행위 분석 및 모니터링',
    title: '위협 탐지 서비스(GuardDuty 등) 활성화',
    severity: 'MEDIUM',
    lawReferences: [
      {
        lawId: 'LAW-ISMSP',
        lawName: 'ISMS-P 인증 등에 관한 고시',
        article: '별표 7 (2.11.3)',
        effectiveDate: '2024-07-24',
        summary: '침해사고 징후 및 이상행위를 실시간으로 탐지·모니터링하는 체계를 운영하여야 한다.',
      },
    ],
    applicability: {
      all: [{ fact: 'company.uses_cloud', op: '==', value: true }],
    },
    evaluation: {
      all: [{ fact: 'tech.threat_detection_enabled', op: '==', value: true }],
    },
    remediation: {
      title: '위협 탐지 서비스 활성화',
      action: 'GuardDuty를 활성화하거나, 타사 위협 탐지 솔루션을 운영 중이면 사유 코드와 함께 수동으로 값을 입력하십시오.',
    },
  },
  {
    ruleId: 'RULE-TECH-019',
    version: '2026.3',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.6.2',
    ismspControlName: '정보시스템 접근',
    title: 'SSH root 직접 로그인 차단 (PermitRootLogin no)',
    severity: 'HIGH',
    lawReferences: [
      {
        lawId: 'LAW-SAFE',
        lawName: '개인정보의 안전성 확보조치 기준',
        article: '제5조 제2항',
        effectiveDate: '2026-07-01',
        summary: '개인정보취급자별 개별 계정을 발급하고 공용·최고관리자 직접 접속을 제한하여야 한다.',
      },
    ],
    evaluation: {
      all: [{ fact: 'tech.ssh_root_login_disabled', op: '==', value: true }],
    },
    remediation: {
      title: 'SSH root 로그인 차단',
      action: 'sshd_config 에 PermitRootLogin no 를 설정하고 일반 계정 로그인 후 권한 상승(sudo)을 사용하십시오.',
    },
  },
  {
    ruleId: 'RULE-TECH-020',
    version: '2026.3',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.9.6',
    ismspControlName: '시간 동기화',
    title: '시스템 시각 NTP 동기화',
    severity: 'MEDIUM',
    lawReferences: [
      {
        lawId: 'LAW-ISMSP',
        lawName: 'ISMS-P 인증 등에 관한 고시',
        article: '별표 7 (2.9.6)',
        effectiveDate: '2024-07-24',
        summary: '로그 기록 및 트랜잭션 시각의 정확성을 위해 모든 주요 정보시스템의 시각을 표준시(NTP)와 동기화하여야 한다.',
      },
    ],
    evaluation: {
      all: [{ fact: 'tech.time_sync_enabled', op: '==', value: true }],
    },
    remediation: {
      title: 'NTP 시각 동기화 구성',
      action: 'chrony 또는 systemd-timesyncd 로 신뢰할 수 있는 NTP 서버와 동기화하십시오.',
    },
  },
  {
    ruleId: 'RULE-TECH-021',
    version: '2026.3',
    status: 'ACTIVE',
    domain: '2. 보호대책 요구사항',
    ismspControlCode: '2.10.1',
    ismspControlName: '보안시스템 운영',
    title: '호스트 방화벽 활성화',
    severity: 'MEDIUM',
    lawReferences: [
      {
        lawId: 'LAW-SAFE',
        lawName: '개인정보의 안전성 확보조치 기준',
        article: '제6조 제1항',
        effectiveDate: '2026-07-01',
        summary: '침입차단시스템(방화벽) 등 접근통제 시스템을 설치·운영하여 비인가 접근을 차단하여야 한다.',
      },
    ],
    evaluation: {
      all: [{ fact: 'tech.host_firewall_enabled', op: '==', value: true }],
    },
    remediation: {
      title: '호스트 방화벽 활성화',
      action: 'firewalld 또는 ufw 를 활성화하고 필요한 포트만 허용하십시오.',
    },
  },
  ...EXTENDED_RULES,
];
