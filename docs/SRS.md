# AuditPulse 소프트웨어 요구사항 명세서 (SRS)

- **문서 버전**: v0.2 (초기 설계 기준선 — ISMS-P 핵심 요구사항 및 Agent Manager · Protobuf 분산 수집 설계)
- **작성일**: 2026-12-11
- **대상 시스템**: AuditPulse (멀티 프레임워크 상시 컴플라이언스 플랫폼 · ISMS-P 기본 탑재)
- **작성 기준**: ISO/IEC/IEEE 29148 기반 실무형 SRS

> **안내**: 본 SRS는 초기 설계 기준선이며, 이후 확장된 멀티 프레임워크(`ISMS-P · ISO 27001 · SOC 2`), DataHub YAML 수집기, 초경량 Webhook 수신기, 상시 점검 운영 리포트, 사내 보안정책 매핑(AI)의 최신 구현 현황은 [docs/ROADMAP.md](ROADMAP.md)와 [docs/ARCHITECTURE.md](ARCHITECTURE.md)를 참고하세요.

---

## 1. 개요 (Introduction)

### 1.1 목적
본 문서는 **AuditPulse-ISMS-P** 시스템의 기능적·비기능적 요구사항, 데이터 구조, 외부 인터페이스 및 검증 기준을 정의한다.

본 시스템의 핵심 목표는 다음과 같다.
1. ISMS-P 인증과 관련된 국내 법령·고시 및 인증기준을 자동으로 수집하고 개정 사항을 추적한다.
2. 자유 서술형 인터뷰 방식을 배제하고, **정형화된 입력 스키마(웹 폼 + 인프라 설정/API 자동 수집)**로 회사 현황을 수집한다.
3. **결정론적 규칙 엔진(Deterministic Rule Engine)**으로 법령·인증기준 대비 회사의 준수 현황을 자동 판정하고, 멀티포맷(웹 대시보드, PDF, Excel/CSV, JSON/Markdown) 리포트를 자동 발행한다.

### 1.2 제품 범위 (Scope)

#### 포함 범위 (In-Scope)
- 국가법령정보센터 Open API 및 로컬 Markdown 법령 저장소(`laws/*.md`) 기반 ISMS-P 관련 법령·고시 수집 및 개정 감지(Diff)
- 법령 조항과 ISMS-P 인증기준(관리체계 수립 및 운영 / 보호대책 / 개인정보 처리단계별 요구사항)의 구조화 매핑
- 법령 개정 감지 시 AI(LLM)를 활용한 평가 규칙(Rule) 변경 초안 생성 및 관리자 승인 워크플로우
- 정형 스키마 기반 회사 현황 웹 입력(자유 서술 배제) + 인프라 설정 파일(JSON/YAML 등) 업로드 + **Agent Manager(gRPC/Protobuf) 및 다중 분산 Collector Agent 자동 수집**
- 다중 에이전트 수집 결과의 **보수적 집계(Worst-Case Aggregation)** 및 원인 호스트 추적
- 결정론적 규칙 엔진 기반 자동 갭(Gap) 분석, 적용 대상 여부(N/A) 자동 판별, 증적 유효기간/만료 임박 판정
- 웹 대시보드, PDF, Excel/CSV, JSON/Markdown 리포트 자동 생성 및 정기 발행

#### 제외 범위 (Out-of-Scope)
- 법률 자문 또는 공인 인증심사기관(KISA/금융보안원 등)의 공식 심사 대체
- 인프라 설정의 자동 변경(Auto-Remediation) — 본 시스템은 읽기 전용 수집 및 진단·보고에 집중
- 자유 대화형(Chatbot) 인터뷰를 통한 비정형 현황 청취

> **면책 고지 원칙**: 본 시스템이 산출하는 모든 진단 결과와 리포트에는 "법률 자문 또는 공식 인증심사 결과가 아닌 내부 자체 점검 참고 자료"라는 면책 문구와 함께 평가 시점의 법령 기준일·조항 번호를 반드시 표기한다.

### 1.3 용어 및 약어 정의

| 용어 / 약어 | 정의 |
| --- | --- |
| **ISMS-P** | 정보보호 및 개인정보보호 관리체계 인증(Personal Information & Information Security Management System) |
| **원자적 요건 (Atomic Requirement)** | 단일 법령 조항 또는 ISMS-P 통제항목을 기계가 참/거짓 또는 수치 비교로 판정할 수 있도록 분해한 최소 평가 단위 |
| **평가 규칙 (Rule)** | 적용 조건(`applicability`)과 충족 조건(`evaluation`), 심각도, 근거 조항, 보완 권고 템플릿으로 구성된 정형 JSON/YAML 명세 |
| **정형 현황 (Structured Posture)** | 자유 텍스트 없이 사전에 정의된 스키마(Boolean, Enum, Number, Date, Array 등)로 수집·정규화된 기업의 보안 및 개인정보 처리 상태 |
| **증적 (Evidence)** | 관리적·기술적 통제 이행을 입증하는 파일(정책서, 승인서, 점검표, 로그 등) 및 그 메타데이터(승인일, 만료일, 해시) |
| **HITL (Human-in-the-Loop)** | AI가 생성한 법령 규칙 초안을 시스템에 즉시 반영하지 않고, 법규/보안 관리자의 검토 및 승인을 거쳐 활성화하는 통제 절차 |
| **RBAC** | 역할 기반 접근통제 (Role-Based Access Control) |
| **Agent Manager** | 다수의 분산 Collector Agent를 gRPC/Protobuf로 등록·모니터링·정책 하달하고 수집된 팩트를 보수적으로 집계하는 중앙 서버 모듈 |
| **Collector Agent** | Linux/Windows 서버, 클라우드 VPC, DB망 등에 설치되어 아웃바운드 gRPC로 설정 메타데이터만 수집·전송하는 경량 에이전트 |
| **Worst-Case Aggregation** | 복수의 에이전트가 동일 항목을 보고할 때 컴플라이언스 기준상 가장 취약한 상태(`AND`/`MIN`/`MAX`/최저 보안등급)로 집계하는 원칙 |

### 1.4 참조 법령 및 기준
- 「개인정보 보호법」 (로컬 저장소: `laws/LAW-PIPA.md`), 동법 시행령 및 시행규칙
- 「개인정보의 안전성 확보조치 기준」 (로컬 저장소: `laws/LAW-SAFE.md`)
- 「정보통신망 이용촉진 및 정보보호 등에 관한 법률」 (로컬 저장소: `laws/LAW-ICNA.md`), 동법 시행령 및 시행규칙
- 「정보보호 및 개인정보보호 관리체계 인증 등에 관한 고시」 (로컬 저장소: `laws/LAW-ISMSP.md`) 및 KISA ISMS-P 인증기준 안내서
- 국가법령정보센터 Open API 명세 (`LAW_API_OC` 등록 시 실시간 전환)
- 분산 에이전트 Protobuf 인터페이스 명세: `proto/auditpulse_agent.proto` (`auditpulse.agent.v1`)

---

## 2. 전반적 설명 (Overall Description)

### 2.1 시스템 아키텍처 개요

시스템은 **법령·규칙 파이프라인**, **하이브리드 정형 현황 수집기**, **결정론적 평가 엔진**, **멀티포맷 리포트 생성기**의 4개 핵심 영역으로 구성된다.

```mermaid
flowchart LR
    subgraph LawPipe["1. 법령 수집 및 규칙화 파이프라인"]
        L1["국가법령정보센터 API / 고시"] --> L2["법령 수집기 (Scheduler)"]
        L2 --> L3["조항 파서 및 Diff 감지기"]
        L3 --> L4["AI 규칙 초안 생성기 (LLM)"]
        L4 --> L5["관리자 검토/승인 (HITL)"]
        L5 --> L6[("활성 규칙 저장소 (Rule Registry)")]
    end

    subgraph InputPipe["2. 하이브리드 정형 현황 수집 및 분산 에이전트"]
        A1["분산 Collector Agents\n(Host / Cloud / DB / IdP)"] -- "Outbound gRPC/Protobuf (mTLS)" --> M1["Agent Manager\n(등록·Heartbeat·정책하달)"]
        M1 --> M2["멀티 에이전트 보수적 집계기\n(Worst-Case Aggregator)"]
        I1["정형 웹 폼 (Boolean/Enum/Number/Date)"] --> I4["스키마 검증 및 정규화기"]
        I2["설정 파일 업로드 (JSON/YAML)"] --> I4
        M2 --> I4
        I4 --> I5[("회사 현황 스냅샷 및 증적 저장소")]
    end

    subgraph EvalPipe["3. 결정론적 평가 엔진"]
        L6 --> E1["Rule Evaluation Engine"]
        I5 --> E1
        E1 --> E2[("불변 진단 결과 스냅샷")]
    end

    subgraph ReportPipe["4. 멀티포맷 리포트 생성"]
        E2 --> R1["웹 대시보드 (HTML)"]
        E2 --> R2["PDF 리포트 생성기"]
        E2 --> R3["Excel / CSV 매트릭스 생성기"]
        E2 --> R4["JSON / Markdown 출력 및 API"]
    end
```

### 2.2 핵심 설계 원칙
1. **자유 입력 배제 (Schema-First Input)**: 모든 현황 입력 필드는 JSON Schema로 타입, 허용 값(Enum), 범위, 필수 여부를 강제하여 입력 해석의 모호함을 제거한다.
2. **100% 결정론적 판정 (Deterministic Evaluation)**: 동일한 `규칙 버전`과 `현황 스냅샷`을 입력하면 항상 동일한 판정 결과를 생성한다. AI(LLM)는 판정 주체로 사용하지 않는다.
3. **AI 역할의 엄격한 제한**: AI는 오직 **공개 법령 변경분(Diff)을 평가 규칙 초안으로 변환**하는 보조 역할에만 사용하며, 회사 내부 민감정보·증적 데이터는 외부 LLM에 전송하지 않는다.
4. **완전한 감사 추적성 (Full Auditability)**: 모든 판정 결과는 `법령 버전` + `규칙 버전` + `현황 스냅샷` + `증적 해시`와 불변하게 연결된다.

### 2.3 사용자 유형 및 권한 (RBAC)

| 역할 (Role) | 주요 책임 | 핵심 권한 |
| --- | --- | --- |
| **시스템 관리자 (System Admin)** | 계정/권한, 커넥터 인증정보, 배치 스케줄 관리 | 전체 설정, 사용자/RBAC 관리, 감사 로그 열람 |
| **보안·법규 관리자 (Compliance Admin)** | 법령 개정 검토, AI 규칙 초안 승인, 평가 실행 및 공식 리포트 발행 | 규칙 승인/활성화, 전체 현황 열람/수정, 평가 실행, 리포트 발행 |
| **현업 담당자 (Domain Owner)** | 담당 영역(인프라, HR, 개인정보 등) 정형 현황 입력 및 증적 업로드 | 배정된 영역의 현황 입력·수정, 증적 업로드, 담당 개선 과제 갱신 |
| **경영진 / 내부 감사자 (Auditor / Viewer)** | 전사 준수율 모니터링, 리포트 조회 및 다운로드 | 대시보드 열람, 리포트 다운로드, 감사 이력 조회 (수정 불가) |
| **외부 연동 시스템 (API Client)** | CI/CD, 사내 포털, 티켓 시스템과 자동 연동 | 토큰 기반 읽기/스냅샷 제출/리포트 조회 API (스코프 제한) |

### 2.4 운영 환경 및 제약사항
- **배포 형태**: 컨테이너 기반 웹 애플리케이션(Frontend + Backend API + Worker/Scheduler + RDB + Object Storage)으로 온프레미스 또는 사내 전용 VPC 클라우드 배포를 지원한다.
- **외부 API 의존성**: 국가법령정보센터 Open API 장애 또는 호출 제한 시 기존 캐시된 법령 버전을 유지하며, 지수 백오프(Exponential Backoff) 재시도 및 관리자 장애 알림을 제공한다.
- **규칙 정형화 한계**: 일부 주관적 판단이 필요한 관리적 요건(예: "적절한 수준의 교육 내용")은 **검증 가능한 대리 지표(Proxy Metric)**(예: 교육 실시 여부, 이수율 %, 교육 자료·이수 대장 증적 첨부, 최근 실시일)로 치환하여 정형화한다.

---

## 3. 기능 요구사항 (Functional Requirements)

> 우선순위 표기: **Must** (MVP 필수), **Should** (MVP 권장/Phase 2 우선), **Could** (후속 확장)

### 3.1 법령 및 ISMS-P 인증기준 자동 수집·관리 (`FR-LAW`)

| ID | 요구사항명 | 상세 명세 | 우선순위 |
| --- | --- | --- | --- |
| **FR-LAW-001** | 법령 정기 자동 수집 | 시스템은 설정된 주기(기본: 일 1회)로 국가법령정보센터 Open API에서 대상 법령·시행령·시행규칙·고시를 자동 수집해야 한다. 관리자의 수동 즉시 동기화 트리거도 지원한다. | Must |
| **FR-LAW-002** | 조항 단위 파싱 및 버전 관리 | 수집된 법령 원문을 `법령 → 편/장/절 → 조 → 항 → 호 → 목` 단위로 구조화하여 저장하고, 공포일·시행일·법령 ID 기준으로 스냅샷 버전을 관리한다. | Must |
| **FR-LAW-003** | 개정 자동 감지 (Diff) | 신규 수집본과 직전 활성본을 조항 단위로 비교하여 신설·개정·삭제된 조항을 자동 식별하고, 해당 조항과 매핑된 ISMS-P 통제항목 및 평가 규칙 목록을 영향도 리포트로 생성한다. | Must |
| **FR-LAW-004** | ISMS-P 기준 마스터 및 매핑 | ISMS-P 인증기준(영역·항목 코드·요구사항·주요 확인사항) 마스터 데이터를 관리하며, 각 통제항목과 관련 법령 조항 간 N:M 매핑을 유지한다. | Must |
| **FR-LAW-005** | AI 기반 규칙 변경 초안 생성 | `FR-LAW-003`에서 법령 변경이 감지되면, LLM을 호출하여 변경된 조항 원문과 기존 평가 규칙을 비교한 **신규/수정 규칙(JSON/YAML) 초안**, 변경 요약, 근거 조항을 자동 생성한다. | Must |
| **FR-LAW-006** | 규칙 승인 워크플로우 (HITL) | 모든 AI 생성 규칙 초안은 `DRAFT` 상태로 저장되며, 보안·법규 관리자가 Diff 검토 및 기존 회사 현황 대상 영향도 시뮬레이션(Dry-run)을 수행한 뒤 `APPROVED`로 승인해야만 `ACTIVE`로 반영된다. 반려 시 사유를 기록한다. | Must |
| **FR-LAW-007** | 수동 규칙 편집 및 시뮬레이션 | 관리자는 웹 UI 또는 Git/JSON 임포트를 통해 규칙을 직접 작성·수정할 수 있으며, 반영 전 스키마 유효성 검증과 단위 테스트 케이스 실행을 지원한다. | Should |

### 3.2 하이브리드 정형 현황 입력 및 자동 수집 (`FR-INP`)

| ID | 요구사항명 | 상세 명세 | 우선순위 |
| --- | --- | --- | --- |
| **FR-INP-001** | 기업 프로필 정형 입력 | 의무 인증 대상 여부 및 법령별 강화 기준 적용 여부를 자동 판별하기 위해 기업 프로필(업종, 정보통신서비스 매출액, 일평균 이용자 수, 보유 개인정보 건수, 고유식별·민감정보 처리 여부, 위탁/국외이전 여부, 클라우드 사용 여부 등)을 정형 필드로 입력받는다. | Must |
| **FR-INP-002** | Schema-Driven 정형 웹 폼 | 자유 서술 입력창을 배제하고, JSON Schema에 정의된 타입(`boolean`, `enum`, `integer`, `number`, `date`, `multi_select`)만으로 회사 현황 입력 폼을 자동 렌더링한다. 기업 프로필에 따라 해당 없는 항목은 자동 숨김/비활성(`N/A` 후보) 처리한다. | Must |
| **FR-INP-003** | 설정 파일 업로드 및 정규화 | 사용자가 업로드한 인프라/보안 설정 파일(JSON, YAML, Terraform State 등)을 파싱하여 내부 표준 현황 스키마 필드로 자동 매핑한다. 매핑 실패 또는 스키마 위반 항목은 필드 단위 오류 메시지를 반환한다. | Must |
| **FR-INP-004** | 클라우드/인프라 API 자동 수집 | 읽기 전용(Read-Only) 커넥터를 통해 주요 클라우드/인프라 설정(예: AWS IAM 비밀번호 정책, CloudTrail 보관기간, KMS/RDS 암호화 여부, S3 퍼블릭 접근 차단, 백업 설정 등)을 스케줄 또는 온디맨드로 자동 수집해 표준 현황 스키마에 반영한다. | Must |
| **FR-INP-005** | 입력 출처 우선순위 및 충돌 처리 | 동일 필드에 대해 `자동 수집(API)`과 `수동 입력(Form)` 값이 공존할 경우 출처(Source)와 수집 시각을 함께 기록하며, 기본 정책(예: 자동 수집 값 우선, 수동 오버라이드 시 사유 코드 선택 및 감사 로그 기록)에 따라 병합한다. | Should |
| **FR-INP-006** | 증적 첨부 및 유효기간 관리 | 관리적 통제 항목에 증적 파일(PDF, PNG, XLSX 등)을 첨부할 수 있으며, 파일 업로드 시 `문서 유형(Enum)`, `승인일(Date)`, `유효기간/갱신주기(Number)`, `담당자`를 필수 메타데이터로 입력받고 SHA-256 해시를 자동 저장한다. | Must |
| **FR-INP-007** | 영역별 분담 및 만료 알림 | 보안 관리자는 영역별 현업 담당자를 지정할 수 있으며, 미입력 필수 필드 및 증적 유효기간 만료 임박(D-30, D-7, 만료) 시 자동 알림을 발송한다. | Should |

### 3.3 결정론적 규칙 평가 및 갭 분석 엔진 (`FR-EVL`)

| ID | 요구사항명 | 상세 명세 | 우선순위 |
| --- | --- | --- | --- |
| **FR-EVL-001** | 규칙 표현 스키마 (Rule DSL) | 각 평가 규칙은 적용 조건(`applicability`), 평가 식(`conditions`: 비교·논리·집합·날짜 연산), 결과 심각도(`CRITICAL`/`HIGH`/`MEDIUM`/`LOW`), 매핑된 `ISMS-P 항목 코드`와 `법령 조항 ID`, 보완 조치 템플릿을 구조화된 JSON/YAML로 정의한다. | Must |
| **FR-EVL-002** | 자동 평가 트리거 | 평가는 ① 관리자 온디맨드 실행, ② 현황 스냅샷 확정 시, ③ 신규 규칙 활성화 시, ④ 정기 배치 스케줄(예: 일/주간)로 자동 실행된다. | Must |
| **FR-EVL-003** | 5단계 표준 판정 산출 | 각 원자적 요건에 대해 아래 5가지 상태 중 하나를 결정론적으로 산출한다.<br>- `N/A`: `applicability` 조건 미충족(해당 없음)<br>- `PASS`: 평가 식 및 필수 증적 유효성 모두 충족<br>- `WARN`: 현재 충족이나 증적/점검 유효기간 만료 임박(임계치 이내)<br>- `PARTIAL`: 복합 조건 중 일부만 충족<br>- `FAIL`: 필수 조건 미충족 또는 필수 증적 누락/만료 | Must |
| **FR-EVL-004** | 불변 평가 스냅샷 기록 | 모든 평가 실행 결과는 `평가 ID`, `실행 시각`, `적용 법령 버전 집합`, `규칙셋 버전`, `회사 현황 스냅샷 ID`, `항목별 입력값 및 판정 근거`를 불변(Immutable) 레코드로 저장한다. | Must |
| **FR-EVL-005** | 준수율 및 추이 계산 | 전체 및 ISMS-P 3대 영역별 준수율(`PASS / (전체 - N/A)`), 심각도별 미충족 건수, 직전 평가 회차 대비 개선/악화(Delta) 지표를 자동 산출한다. | Must |
| **FR-EVL-006** | 개선 과제(Action Item) 자동 생성 | `FAIL` 또는 `WARN` 판정 항목에 대해 규칙에 정의된 보완 권고 템플릿을 기반으로 개선 과제를 자동 생성하고, 담당자·목표 기한·진행 상태(`OPEN`/`IN_PROGRESS`/`RESOLVED`)를 추적한다. | Should |

### 3.4 멀티포맷 리포트 생성 및 대시보드 (`FR-RPT`)

| ID | 요구사항명 | 상세 명세 | 우선순위 |
| --- | --- | --- | --- |
| **FR-RPT-001** | 실시간 웹 대시보드 (HTML) | 전체/영역별 준수율 게이지, 심각도별 미충족 현황, 증적 만료 임박 목록, 최근 법령 개정 영향 알림, 회차별 준수율 추이 차트를 제공한다. 항목 클릭 시 관련 법령 원문과 입력값, 판정 근거로 드릴다운할 수 있다. | Must |
| **FR-RPT-002** | PDF 리포트 자동 생성 | 특정 평가 스냅샷을 기반으로 ① 경영진 요약(준수율, 핵심 리스크 Top-N, 전회차 대비 추이), ② 영역별 상세 진단 결과, ③ 미충족 항목별 법령 근거 조항 및 보완 권고, ④ 부록(적용 법령 기준일 목록, 면책 조항)이 포함된 PDF를 자동 생성한다. | Must |
| **FR-RPT-003** | Excel / CSV 심사 매트릭스 출력 | ISMS-P 인증심사 대응용 시트(통제항목 코드, 항목명, 관련 법령 조항, 적용 여부, 현재 설정값, 판정 상태, 심각도, 증적 파일명/승인일/만료일, 담당자, 보완 권고)를 Excel(`.xlsx`, 다중 시트 및 조건부 서식 포함) 및 CSV(`.csv`, UTF-8 BOM)로 내보낸다. | Must |
| **FR-RPT-004** | JSON / Markdown 리포트 출력 | 외부 시스템 연동·CI/CD 검증·Git 버전 관리를 위해 동일 평가 스냅샷을 구조화된 JSON(스키마 버전 포함) 및 Markdown(`.md`) 문서로 출력하고, REST API 및 Webhook으로 다운로드/전송할 수 있다. | Must |
| **FR-RPT-005** | 정기 리포트 자동 발행 | 월간/분기/반기 등 설정된 스케줄에 따라 평가를 실행하고 지정된 포맷(PDF/Excel 등)의 리포트를 자동 생성하여 보관하며, 지정 수신자에게 이메일 또는 Slack/Webhook으로 알림을 발송한다. | Should |

### 3.5 인증, 권한 및 감사 로그 (`FR-ADM`)

| ID | 요구사항명 | 상세 명세 | 우선순위 |
| --- | --- | --- | --- |
| **FR-ADM-001** | 인증 및 RBAC | 이메일/비밀번호(MFA 지원) 또는 사내 SSO(OIDC/SAML 2.0) 로그인을 지원하며, `2.3`절의 역할별 접근 권한을 API 및 UI 전 계층에서 강제한다. | Must |
| **FR-ADM-002** | 감사 로그 (Audit Trail) | 로그인/실패, 법령 동기화, 규칙 초안 승인/반려, 현황 값 변경(이전/이후 값), 증적 업로드/다운로드/삭제, 에이전트 등록/정책 변경, 평가 실행, 리포트 다운로드 이벤트를 타임스탬프·행위자·IP와 함께 위변조 방지 로그로 기록한다. | Must |

### 3.6 분산 에이전트 수집 및 Agent Manager (`FR-AGT`)

> 상세 Protobuf 계약은 `proto/auditpulse_agent.proto` (`package auditpulse.agent.v1`)를 기준으로 한다.

| ID | 요구사항명 | 상세 명세 | 우선순위 |
| --- | --- | --- | --- |
| **FR-AGT-001** | 에이전트 등록 및 수명주기 관리 | 다수의 대상 환경(Linux/Windows/macOS 호스트, AWS/GCP/Azure VPC, DB망, IdP)에 설치된 Collector Agent가 사전 발급된 Enrollment Token 및 mTLS를 통해 `RegisterAgent` RPC로 등록하고 고유 `agent_id`, 세션 토큰, 초기 수집 정책을 발급받는다. | Must |
| **FR-AGT-002** | Protobuf 기반 정형 팩트 보고 | 에이전트는 `ReportFacts` RPC를 통해 `FactObservation`(`oneof typed_value`: bool/int64/double/enum/list/date)과 원본 설정 스냅샷의 `evidence_sha256`만 전송한다. 멱등성 키(`report_id`)로 중복 수신을 방지하며, 스키마 위반 항목은 `RejectedObservation` 코드로 부분 거부·진단한다. | Must |
| **FR-AGT-003** | Heartbeat 및 오프라인 탐지 | 에이전트는 정책 주기(기본 60초)로 `Heartbeat` RPC를 전송하며, Manager는 3주기 연속 미응답 시 에이전트 상태를 `OFFLINE`으로 전환하고 관리자 알림 및 해당 에이전트 관할 항목의 신선도 경고(`WARN`)를 표시한다. | Must |
| **FR-AGT-004** | 멀티 에이전트 보수적 집계 (Worst-Case) | 복수 에이전트가 동일 `fact_key`를 보고할 경우 아래 원칙으로 자동 집계하여 중앙 현황 스냅샷에 반영하며, 미충족 원인 에이전트(`offending_agents`) 목록을 함께 기록한다.<br>- `boolean`: 논리곱 **AND** (1대라도 `false`면 `false`)<br>- 최소 기준 숫자(보관일수·비밀번호 길이 등): **MIN**<br>- 최대 허용 숫자(점검주기·퇴사자 회수시간 등): **MAX**<br>- 보안등급 `enum`(예: `tls_min_version`): **최저 보안등급** (`NONE < TLS_1_0 < TLS_1_2 < TLS_1_3`) | Must |
| **FR-AGT-005** | 중앙 정책 하달 및 원격 즉시 수집 | 관리자는 `GetCollectionPolicy` 및 `Heartbeat`/`ControlStream`의 `ManagerCommand`(`COLLECT_NOW`, `UPDATE_POLICY`, `PAUSE_COLLECTION`)를 통해 특정 에이전트 또는 전체 에이전트 그룹에 수집 주기·허용 팩트 목록을 원격 배포하고 즉시 수집을 트리거할 수 있다. | Should |
| **FR-AGT-006** | 에이전트 관리 UI 및 원인 호스트 드릴다운 | 웹 대시보드에 설치된 에이전트 목록(호스트명, `AgentType`, `NetworkZone`, 상태, 버전, 마지막 Heartbeat)을 표시하고, 진단 항목 상세 화면에서 해당 항목을 `FAIL`/`WARN`으로 만든 구체적 호스트와 `target_resource`를 추적할 수 있어야 한다. | Should |

---

## 4. 핵심 데이터 모델 및 정형 스키마 설계

### 4.1 핵심 엔티티 관계도 (ER Diagram)

```mermaid
erDiagram
    LAW_DOCUMENT ||--o{ LAW_VERSION : has
    LAW_VERSION ||--o{ LAW_ARTICLE : contains
    ISMSP_CONTROL ||--o{ CONTROL_LAW_MAPPING : maps
    LAW_ARTICLE ||--o{ CONTROL_LAW_MAPPING : referenced_by
    ISMSP_CONTROL ||--o{ EVALUATION_RULE : evaluated_by
    LAW_ARTICLE ||--o{ EVALUATION_RULE : basis_for

    COMPANY_PROFILE ||--o{ POSTURE_SNAPSHOT : owns
    POSTURE_SNAPSHOT ||--o{ POSTURE_FACT : contains
    POSTURE_SNAPSHOT ||--o{ EVIDENCE_ITEM : attaches

    COLLECTION_POLICY ||--o{ AGENT_NODE : governs
    AGENT_NODE ||--o{ AGENT_FACT_REPORT : submits
    AGENT_FACT_REPORT }o--|| POSTURE_SNAPSHOT : aggregated_into

    POSTURE_SNAPSHOT ||--o{ EVALUATION_RUN : input_to
    EVALUATION_RUN ||--o{ EVALUATION_RESULT : produces
    EVALUATION_RULE ||--o{ EVALUATION_RESULT : applied_in
    EVALUATION_RUN ||--o{ REPORT_ARTIFACT : generates
    EVALUATION_RESULT ||--o| ACTION_ITEM : creates
```

### 4.2 정형 입력 스키마 예시 (자유 서술 배제)

회사 현황 입력은 아래와 같이 엄격한 타입과 제약 조건을 갖는 Fact 키-값 구조로 제한한다.

```json
{
  "schema_version": "1.0.0",
  "captured_at": "2026-12-10T14:00:00+09:00",
  "company_profile": {
    "industry": "IT_SAAS",
    "ict_annual_revenue_krw": 15000000000,
    "daily_active_users": 120000,
    "personal_info_records_count": 650000,
    "processes_unique_id": true,
    "processes_sensitive_info": false,
    "uses_cloud_providers": ["AWS"],
    "outsources_personal_info": true
  },
  "posture_facts": {
    "auth.password_min_length": {
      "value": 8,
      "source": "CONNECTOR_AWS_IAM",
      "collected_at": "2026-12-10T13:55:00+09:00"
    },
    "auth.mfa_enforced_for_admin": {
      "value": true,
      "source": "CONNECTOR_AWS_IAM",
      "collected_at": "2026-12-10T13:55:00+09:00"
    },
    "log.access_log_retention_days": {
      "value": 365,
      "source": "CONFIG_FILE_UPLOAD",
      "collected_at": "2026-12-10T13:30:00+09:00"
    },
    "policy.internal_mgmt_plan_approved": {
      "value": true,
      "source": "WEB_FORM",
      "evidence_id": "ev-2026-001",
      "approved_date": "2026-01-15",
      "review_cycle_days": 365
    }
  }
}
```

### 4.3 평가 규칙(Rule) 스키마 예시

```json
{
  "rule_id": "RULE-PIPA-LOG-001",
  "version": "2026.1",
  "status": "ACTIVE",
  "ismsp_controls": ["2.9.4"],
  "law_references": [
    {
      "law_name": "개인정보의 안전성 확보조치 기준",
      "article": "제8조 제1항",
      "effective_date": "2023-09-22"
    }
  ],
  "severity": "HIGH",
  "applicability": {
    "all": [
      { "fact": "company_profile.personal_info_records_count", "op": ">=", "value": 50000 }
    ]
  },
  "evaluation": {
    "all": [
      { "fact": "posture_facts.log.access_log_retention_days", "op": ">=", "value": 730 }
    ]
  },
  "remediation_template": {
    "title": "개인정보처리시스템 접속기록 보관기간 2년 이상 확대",
    "action": "정보주체 수 5만 명 이상 처리 기업은 접속기록을 최소 2년(730일) 이상 보관해야 합니다. 로그 보존 정책을 730일 이상으로 상향하고 위변조 방지 저장소에 보관하십시오."
  }
}
```

---

## 5. 외부 인터페이스 요구사항 (External Interface Requirements)

| 인터페이스 | 프로토콜 / 방식 | 방향 | 주요 데이터 및 제약 |
| --- | --- | --- | --- |
| **국가법령정보센터 Open API** | HTTPS REST (XML/JSON) | Inbound | 법령 목록·본문·연혁 조회. API 인증키(OC) 암호화 보관, 미설정 시 로컬 `laws/*.md` 저장소 사용 |
| **Agent Manager gRPC API** | gRPC / Protobuf (`proto3`) over TLS 1.3 / mTLS | Inbound (Agent Outbound-Only) | `proto/auditpulse_agent.proto` (`auditpulse.agent.v1`). 에이전트 등록, Heartbeat, 정형 `FactObservation` 배치 수신, 원격 `ManagerCommand` 하달. **개인정보 원문 전송 금지** |
| **클라우드/인프라 커넥터** | HTTPS REST / SDK (또는 Cloud Agent) | Inbound | AWS(IAM, KMS, CloudTrail, RDS, S3 등) 설정 메타데이터 읽기 전용 수집. 최소 권한 IAM Role/ReadOnly 토큰 사용 |
| **LLM API (규칙 초안 생성 전용)** | HTTPS REST (JSON) | Outbound / Inbound | **공개 법령 변경 텍스트 및 기존 규칙 JSON만 전송**. 기업 프로필·현황·증적 등 내부 민감정보 전송 원천 차단 |
| **알림 채널 (Email / Slack / Webhook)** | SMTP / HTTPS Webhook | Outbound | 법령 개정 감지, 규칙 승인 요청, 증적 만료 임박, 정기 리포트 발행 완료 알림 |
| **AuditPulse 외부 REST API** | HTTPS REST + OpenAPI 3.1 | Bidirectional | 현황 JSON 제출(`POST /api/v1/posture/snapshots`), 평가 실행(`POST /api/v1/evaluations`), 리포트 조회(`GET /api/v1/reports/{id}?format=pdf|xlsx|csv|json|md`) |

---

## 6. 비기능 요구사항 (Non-Functional Requirements)

### 6.1 보안 요구사항 (NFR-SEC)
ISMS-P 대응 시스템 자체가 기업 내부의 핵심 취약점과 증적을 취급하므로 아래 보안 요건을 필수로 충족해야 한다.
- **NFR-SEC-001 (암호화)**: 모든 통신 구간은 TLS 1.3을 적용하며, DB 내 민감 필드(커넥터 자격증명, API 키) 및 저장된 증적 파일은 AES-256-GCM으로 암호화하여 저장한다.
- **NFR-SEC-002 (AI 데이터 격리)**: LLM 호출 계층은 구조적으로 법령·규칙 모듈과만 통신하며, 회사 현황 및 증적 저장소에 접근 권한을 갖지 않는다.
- **NFR-SEC-003 (최소 권한 커넥터)**: 클라우드/인프라 커넥터는 읽기 전용 권한만 요구하며, 쓰기/삭제 권한이 포함된 자격증명 등록 시 경고 표시를 제공한다.
- **NFR-SEC-004 (접속기록 보관)**: 감사 로그는 최소 2년 이상 위변조가 불가능한(Append-only) 형태로 보관한다.
- **NFR-SEC-005 (업로드 파일 검증)**: 증적 및 설정 파일 업로드 시 허용 확장자·MIME 타입·최대 용량(기본 50MB) 검증 및 악성코드/스크립트 실행 차단(정적 스토리지 격리 저장)을 적용한다.
- **NFR-SEC-006 (에이전트 단방향 아웃바운드 & mTLS)**: 모든 분산 에이전트는 중앙 Agent Manager 방향으로만 아웃바운드 gRPC(TLS 1.3 + mTLS) 연결을 수립해야 하며, 대상 서버·DB망의 인바운드 포트 개방을 요구하지 않는다.
- **NFR-SEC-007 (에이전트 개인정보 원문 비수집)**: 에이전트는 대상 시스템의 보안 설정값·수치·불리언 상태 및 설정 파일 SHA-256 해시만 전송하며, 실제 개인정보 레코드·인증 크리덴셜·로그 본문은 수집 및 전송을 원천 차단한다.

### 6.2 신뢰성·정확성·추적성 (NFR-REL)
- **NFR-REL-001 (결정론적 재현성)**: 동일 입력 스냅샷과 규칙 버전에 대한 반복 평가 결과는 100% 동일해야 한다.
- **NFR-REL-002 (근거 연결률)**: 리포트에 출력되는 모든 진단 항목은 100% 하나 이상의 법령 조항 ID 또는 ISMS-P 통제항목 코드와 연결되어야 한다.
- **NFR-REL-003 (승인 없는 규칙 반영 금지)**: AI가 생성한 규칙 초안이 관리자 승인 없이 `ACTIVE` 상태로 전이되는 경로가 코드 레벨에서 원천 차단되어야 한다.

### 6.3 성능 및 확장성 (NFR-PERF)
- **NFR-PERF-001 (평가 응답시간)**: 1개 회사 기준 전체 ISMS-P 규칙셋(약 200~500개 원자적 규칙) 평가 완료 시간은 5초 이내여야 한다.
- **NFR-PERF-002 (리포트 생성 시간)**: PDF 및 Excel 리포트 생성은 비동기 워커로 처리하며 30초 이내 완료(JSON/Markdown은 3초 이내)를 목표로 한다.
- **NFR-PERF-003 (커넥터/규칙 확장성)**: 신규 클라우드 커넥터나 신규 법령 규칙 추가 시 핵심 평가 엔진 코드 수정 없이 어댑터 등록 및 규칙 JSON 추가만으로 확장 가능해야 한다.
- **NFR-PERF-004 (다중 에이전트 수집 처리량)**: Agent Manager는 최소 500대 이상의 동시 연결 에이전트로부터 분당 Heartbeat 및 배치 `ReportFacts`를 안정적으로 처리하며, 에이전트 폭주 시 Rate Limiting 및 멱등성 재시도 처리를 지원한다.

### 6.4 유지보수성 (NFR-MAINT)
- **NFR-MAINT-001 (UI-스키마 분리)**: 정형 입력 웹 폼은 하드코딩하지 않고 중앙 Fact Schema 정의로부터 동적 렌더링하여 법령 개정으로 신규 입력 필드가 추가되어도 프론트엔드 재배포를 최소화한다.

---

## 7. 단계별 구현 로드맵

| 단계 | 목표 | 핵심 구현 범위 |
| --- | --- | --- |
| **Phase 1 (MVP)** | 정형 입력 기반 End-to-End 자동 진단·리포팅 | - 국가법령정보센터 API 수집 및 조항 파싱/Diff 감지<br>- ISMS-P 인증기준 마스터 및 핵심 법령 기반 초기 규칙셋 구축<br>- 기업 프로필 + Schema-driven 정형 웹 폼 + JSON/YAML 설정 파일 업로드<br>- 결정론적 규칙 평가 엔진 + 불변 스냅샷<br>- 4종 리포트(웹 대시보드, PDF, Excel/CSV, JSON/Markdown)<br>- 기본 RBAC 및 감사 로그 |
| **Phase 2 (자동화 고도화)** | 분산 에이전트 · AI 규칙 초안 · 상시 알림 | - **Agent Manager (gRPC/Protobuf) + 보수적 집계기 + 다중 Collector Agent (Host/Cloud)**<br>- 에이전트 관리 UI(온라인/오프라인 탐지, 원인 호스트 드릴다운)<br>- 법령 Diff 기반 AI 규칙 초안 생성 + HITL 승인·시뮬레이션 워크플로우<br>- 증적 만료·법령 개정 알림(Email/Slack) 및 개선 과제(Action Item) 트래킹<br>- 정기 배치 평가 및 리포트 자동 발행 |
| **Phase 3 (엔터프라이즈 확장)** | 멀티 조직 및 외부 생태계 연동 | - 멀티 테넌시(계열사/자회사 통합 모니터링)<br>- 추가 커넥터(GCP, Azure, Okta/Entra ID, GitHub 등)<br>- Jira/Linear 등 외부 이슈 트래커 양방향 연동<br>- SSO(SAML/OIDC) 및 커스텀 사내 내부규정(사규) 규칙 추가 지원 |

---

## 8. 검증 및 인수 기준 (Verification & Acceptance Criteria)

| 검증 영역 | 검증 방법 | 인수 기준 (Pass Criteria) |
| --- | --- | --- |
| **법령 수집·Diff** | Mock 법령 API에 조항 신설·개정·삭제 시나리오 주입 | 변경된 조항과 영향받는 규칙이 100% 정확히 탐지되고 알림 및 초안 생성 트리거 발생 |
| **AI 규칙 초안 & HITL** | 개정 Diff 입력 후 생성된 초안 검증 및 승인/반려 테스트 | 초안이 유효한 Rule JSON Schema를 준수하며, 미승인 초안은 평가 엔진에 절대 반영되지 않음 |
| **정형 입력 검증** | 허용 범위 외 값(음수, 미정의 Enum, 잘못된 날짜, 누락 필드) 입력 테스트 | 잘못된 입력이 100% 차단되며 명확한 필드별 검증 오류 반환 |
| **평가 엔진 결정론성** | 경계값 테스트(예: 개인정보 49,999명 vs 50,000명, 보관기간 729일 vs 730일) 및 10회 반복 실행 | 모든 경계값에서 명세와 일치하는 상태(`N/A`/`PASS`/`FAIL`/`WARN`) 산출 및 반복 실행 시 결과 100% 일치 |
| **멀티포맷 리포트** | 동일 평가 스냅샷으로 PDF/Excel/CSV/JSON/MD 및 대시보드 생성 후 교차 대조 | 4종 포맷의 준수율, 항목 수, 판정 상태, 법령 조항 인용이 100% 상호 일치하며 파일 정상 열람 가능 |
| **보안·격리** | 권한 외 API 접근 테스트, LLM 요청 페이로드 로깅 감사 | 무권한 접근 100% 차단(HTTP 403), LLM 요청 페이로드 내 회사 현황·증적 데이터 0건 확인 |
| **에이전트·Protobuf 집계** | 다중 에이전트(정상 2대 + 취약 1대) 동시 `ReportFacts` 전송, 미등록 토큰·오프라인 Heartbeat 테스트 | 보수적 집계(AND/MIN/MAX/최저 Enum)로 취약 1대 탐지 및 원인 호스트 100% 표시, 미인증 에이전트 `UNAUTHENTICATED` 차단, 3주기 미응답 시 `OFFLINE` 전환 |
