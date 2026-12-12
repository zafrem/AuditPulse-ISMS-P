# AuditPulse 구현 현황 점검 및 추가 구현 로드맵

- **점검 기준일**: 2026-12-12
- **대조 기준**: [docs/SRS.md](SRS.md) (v0.2), [frameworks/isms-p/controls.csv](../frameworks/isms-p/controls.csv) (ISMS-P 공식 101개 기준), [frameworks/README.md](../frameworks/README.md) (멀티 프레임워크 팩)
- **검증 상태**: `npm run build` 3개 워크스페이스 통과 · `npm test` 65/65 통과 (서버 41 + 에이전트 24)

---

## 1. SRS 요구사항 구현 현황 (Traceability Matrix)

> 상태 표기: **완료** (핵심 요구 충족 및 테스트 검증), **부분** (기본 동작 구현 · 운영 확장 필요), **미구현** (추후 구현 대상)

### 1.1 기능 요구사항 (`FR-*`)

| SRS ID | 요구사항명 | 상태 | 현재 구현 및 남은 공백 |
| --- | --- | --- | --- |
| `FR-LAW-001` | 법령 정기 자동 수집 | **완료** | `lawPipeline.ts`, `lawSync.ts` — Open API(`LAW_API_OC`) 정기 수집 + 로컬 `laws/*.md` 폴백 |
| `FR-LAW-002` | 조항 단위 파싱 및 버전 관리 | **완료** | `lawParser.ts` — `## 제N조` 단위 파싱 및 `law_snapshots` 버전 저장 |
| `FR-LAW-003` | 개정 자동 감지 (Diff) | **완료** | `lawDiff.ts` — 조문 신설·개정·삭제 감지 및 영향 규칙 식별 |
| `FR-LAW-004` | ISMS-P 기준 마스터 및 매핑 | **완료** | `frameworks/isms-p/controls.csv` 101개 마스터 및 105개 내장 규칙(자동 23 + 정형·증적 82)으로 **101/101(100%) 커버리지 달성** + `frameworks/iso27001`, `frameworks/soc2` 멀티 프레임워크 팩 확장 |
| `FR-LAW-005` | AI 기반 규칙 변경 초안 생성 | **완료** | `lawPipeline.ts`, `llm.ts` — Claude API 기반 공개 법령 Diff 초안 생성(사내 현황 미전송) |
| `FR-LAW-006` | 규칙 승인 워크플로우 (HITL) | **완료** | `DRAFT → Dry-Run → 승인/반려` 강제, 자동 반영 경로 원천 차단 |
| `FR-LAW-007` | 수동 규칙 편집 및 시뮬레이션 | **부분** | 대기 초안 편집(`PATCH /laws/proposals/:id`)은 완료. **신규 커스텀 규칙 생성(`POST /rules`)·활성 규칙 직접 편집 UI는 미구현** |
| `FR-INP-001` | 기업 프로필 정형 입력 | **완료** | `schema.ts` — 5만 명·고유식별·민감·클라우드·위탁·국외이전 분기 |
| `FR-INP-002` | Schema-Driven 정형 웹 폼 | **완료** | `PostureForm.tsx` — JSON Schema 동적 렌더링, 자유 서술 배제 |
| `FR-INP-003` | 설정 파일 업로드 및 정규화 | **완료** | `configParser.ts` — JSON/YAML 설정 파싱 및 검증 |
| `FR-INP-004` | 클라우드/인프라 자동 수집 | **부분** | AWS(`aws.ts`), Linux Host(`host.ts`), PostgreSQL(`dbLive.ts`), Okta/Entra ID(`idpLive.ts`), 팩트 파일(`factsFile.ts`), DataHub(`datahub.ts`: Snowflake·Splunk·HTTP JSON), 초경량 Webhook 수신기(`logReceiver.ts`: EDR·MDM·VPN·패치·SCM) 구현. **GCP/Azure/Windows/MySQL 네이티브 직접 수집기 미구현** |
| `FR-INP-005` | 입력 출처 우선순위 및 충돌 처리 | **완료** | `merge.ts`, `freshness.ts` — 자동값 우선, 사유 코드 기반 30일 오버라이드 |
| `FR-INP-006` | 증적 첨부·암호화·유효기간 관리 | **완료** | `crypto.ts`, `routes.ts` — AES-256-GCM 저장, SHA-256 검증 다운로드, 확장자 제한 |
| `FR-INP-007` | 영역별 분담 및 만료 알림 | **부분** | Slack/Webhook 만료 알림(`notifications.ts`) 완료. **부서별 `DOMAIN_OWNER` 세분화 스코프 및 SMTP 이메일 발송 미구현** |
| `FR-EVL-001~005` | 결정론적 규칙 평가·스냅샷·준수율 | **완료** | `evaluator.ts` — 3값 논리(`UNKNOWN` 포함), 불변 스냅샷, 출처 해시, Delta |
| `FR-EVL-006` | 개선 과제(Action Item) 관리 | **완료** | `actions.ts`, `ActionsAlertsPanel.tsx` — 자동 생성·해소·재오픈 및 담당자·기한 추적 |
| `FR-RPT-001~004` | 멀티포맷 리포트 & 심사 패키지 | **완료** | 대시보드, PDF, Excel, CSV, JSON, Markdown, 심사 제출 패키지(3시트), 법령 체크리스트, AI 대조 분석 |
| `FR-RPT-005` | 정기 리포트 자동 발행 | **부분** | 주기별 요약 Webhook/Slack 발송 완료. **PDF/Excel 파일 첨부 이메일 발송·정기 스냅샷 아카이빙 미구현** |
| `FR-ADM-001` | 인증 및 RBAC | **부분** | Bearer 토큰 기반 4역할 RBAC 및 UI 토큰 로그인 모달 완료. **SSO(OIDC/SAML 2.0) 및 MFA 로그인 미구현** |
| `FR-ADM-002` | 위변조 방지 감사 로그 | **완료** | `auditExport.ts` — SQLite + JSONL 해시체인 + `verify` UI 검증 + 401/403 감사 |
| `FR-AGT-001~006` | gRPC/Protobuf 분산 에이전트 | **부분** | 5개 RPC, mTLS, 보수적 집계, 오프라인 탐지, `COLLECT_NOW` 완료. **토큰 자동 로테이션(`ROTATE_TOKEN`) 및 gRPC Rate Limit 미구현** |

### 1.2 비기능 요구사항 (`NFR-*`)

| SRS ID | 요구사항명 | 상태 | 비고 |
| --- | --- | --- | --- |
| `NFR-SEC-001` | 전송 TLS + 저장 AES-256-GCM 암호화 | **부분** | gRPC TLS/mTLS 및 증적 AES-256-GCM 완료. **HTTP 서버 자체 TLS(또는 리버스 프록시 구성) 및 DB 내 Webhook URL/API 키 필드 암호화 보강 필요** |
| `NFR-SEC-002~007` | AI 격리·최소권한·로그보관·파일검증·비수집 | **완료** | 코드·테스트 검증 완료 |
| `NFR-REL-001~003` | 결정론성·근거연결·HITL 강제 | **완료** | 100% 결정론성 및 HITL 강제 |
| `NFR-PERF-001~004` | 평가/리포트 SLA·대규모 에이전트 처리 | **부분** | 단일 회사 평가는 ms 단위. **대용량 PDF 비동기 워커 분리 및 500대+ 에이전트 gRPC Rate Limiting/백프레셔 미구현** |

---

## 2. ISMS-P 101개 통제항목 커버리지 현황

현재 [frameworks/isms-p/controls.csv](../frameworks/isms-p/controls.csv) 기준 **101개 공식 인증기준 전체(100.0%)**가 105개 내장 규칙과 연결되어 있습니다(`unverifiedRules = 0`, `invalidRules = 0`). 확장된 72개 항목은 기본값이 `null`(`UNKNOWN`)이므로 실제 입력과 증적이 등록되기 전까지 거짓 `PASS`를 표시하지 않습니다.

| ISMS-P 영역 | 공식 기준 | 규칙 연결 | 커버리지 | 자동/수동 구성 |
| --- | ---: | ---: | ---: | --- |
| 1. 관리체계 수립 및 운영 | 16 | 16 | **100%** | 정형 입력 + 증적 유효기간 추적 |
| 2. 보호대책 요구사항 | 64 | 64 | **100%** | 자동 수집 규칙 23개 + 정형·증적 규칙 |
| 3. 개인정보 처리단계별 요구사항 | 21 | 21 | **100%** | 자동 파기 수집 + 정형·증적 규칙 |
| **합계** | **101** | **101** | **100%** | 총 105개 활성 규칙 (자동 23 · 수동 정형 82) |

---

## 3. 추가 구현 대상 백로그 (우선순위별)

### P0 — 실운영 도입 전 반드시 필요한 항목

1. **운영 배포 패키지 (`Dockerfile`, `docker-compose.yml`, 리버스 프록시 TLS 가이드)**
   - **필요 이유**: 현재 로컬 `npm start` 실행만 가능하며, 사내 서버/VPC에 HTTPS(TLS 1.3) + gRPC mTLS + 영속 볼륨(`data/`, `laws/`, `templates/`)으로 표준 배포할 패키지가 없음.
   - **구현 범위**: 멀티스테이지 `Dockerfile`(서버·에이전트 분리 이미지), `docker-compose.yml`, Nginx/Caddy HTTPS 종단 샘플, SQLite 정기 백업 스크립트.

2. **DataHub(Splunk/Snowflake) 및 초경량 Webhook 수신기 기반 실환경 튜닝**
   - **현재 구현**: [agents/src/collectors/datahub.ts](../agents/src/collectors/datahub.ts) 및 [queries/README.md](../queries/README.md) 선언형 YAML 쿼리 팩(`snowflake` / `splunk` / `http_json`), 그리고 SIEM/Data Lake가 없는 환경용 초경량 Webhook 수신기([agents/src/collectors/logReceiver.ts](../agents/src/collectors/logReceiver.ts)) 구현 완료.
   - **남은 작업**: 고객사 실제 테이블·인덱스 구조에 맞춘 쿼리 팩 튜닝 및 필요 시 BigQuery/Databricks/ClickHouse 네이티브 드라이버 확장.

3. **활성 규칙 직접 관리 및 사내 내규(커스텀 규칙) 빌더 (`FR-LAW-007`)**
   - **필요 이유**: 기업마다 내부 정책 임계치(예: 키 교체 90일→60일, 교육 이수율 95%→100%)가 다르며, 사내 내규 규칙을 추가할 수 있어야 함.
   - **구현 범위**: `POST /api/v1/rules`, `PUT /api/v1/rules/:ruleId`, 비활성화/버전 이력 조회 API 및 웹 UI 규칙 편집기 + 단위 시뮬레이션.

4. **DB 내 민감 설정값 암호화 (`NFR-SEC-001` 완전 충족)**
   - **필요 이유**: 증적 파일은 AES-256-GCM 암호화 완료되었으나, SQLite `meta_state`에 저장되는 `notification_settings.webhookUrl` 등 민감 설정 필드는 평문 저장 중.
   - **구현 범위**: `crypto.ts`의 키 관리 모듈을 재사용해 DB 저장 시 민감 설정 필드 암호화 적용.

---

### P1 — 현장 수집·보안·운영 자동화 고도화

5. **추가 실수집기 및 Go 단일 바이너리 에이전트**
   - **DB**: MySQL/MariaDB, Oracle 읽기 전용 메타데이터 수집기 추가
   - **OS / 단말**: Windows Server(GPO·Defender·Firewall), macOS(FileVault·Gatekeeper), MDM/EDR(Intune·Jamf) 커넥터
   - **클라우드**: GCP(IAM·GCS·Cloud Audit Logs), Azure(Entra·Storage·Defender) 수집기
   - **배포 경량화**: 현재 Node/TS 에이전트 외에 [proto/auditpulse_agent.proto](../proto/auditpulse_agent.proto)를 공유하는 **Go 단일 정적 바이너리 에이전트** 제공(운영 서버 Node 런타임 불필요).

6. **gRPC 운영 안정화 (`NFR-PERF-004`, `ROTATE_TOKEN`)**
   - 500대+ 동시 에이전트 보고 대비 Rate Limiting 및 보고 배치 큐잉
   - 30일 만료 전 `COMMAND_TYPE_ROTATE_TOKEN` 기반 무중단 에이전트 세션 토큰 자동 갱신

7. **부서별 권한 스코프(Domain Owner) & SMTP 이메일 리포트 발송 (`FR-INP-007`, `FR-RPT-005`)**
   - `DOMAIN_OWNER`가 본인에게 배정된 영역/팩트만 수정 가능하도록 스코프 제어
   - Slack/Webhook 외 사내 SMTP 이메일 발송 및 정기 PDF/Excel 리포트 첨부 발송·아카이브 보관

8. **대용량 리포트 비동기 생성 잡 (`NFR-PERF-002`)**
   - PDF/Excel/심사 패키지 생성을 비동기 작업 큐(`POST /reports/jobs` → 폴링/다운로드)로 분리해 동시 요청 시 이벤트 루프 블로킹 방지

---

### P2 — 엔터프라이즈 확장 (Phase 3)

9. **SSO (OIDC / SAML 2.0) 및 MFA 로그인 (`FR-ADM-001`)**
   - 사내 Okta / Microsoft Entra ID / Keycloak OIDC 연동, 역할 자동 매핑, 세션 만료 통제

10. **멀티 테넌시 (계열사·자회사 통합 거버넌스)**
    - 회사별 데이터 격리(또는 PostgreSQL 백엔드 전환) + 그룹사 CISO용 전사 통합 대시보드

11. **외부 이슈 트래커 양방향 연동**
    - 내부 개선 과제(`action_items`)를 Jira / Linear / GitHub Issues 티켓으로 자동 발행하고, 티켓 완료 시 AuditPulse 과제 상태 동기화

12. **PostgreSQL 저장소 어댑터 (HA/다중 인스턴스 운영)**
    - 단일 노드 SQLite 외에 다중 서버 이중화 운영이 필요한 대기업용 PostgreSQL 백엔드 지원

---

## 4. 권장 다음 구현 순서

| 단계 | 추천 작업 | 기대 효과 |
| --- | --- | --- |
| **Step A (운영 배포)** | P0-1 Docker 배포 패키지 + P0-4 민감 설정 암호화 | 사내 서버/VPC에 HTTPS·mTLS로 즉시 안전하게 설치 가능 |
| **Step B (규칙·허브 고도화)** | P0-2 고객사 DataHub 쿼리 팩 실환경 튜닝 + P0-3 커스텀 규칙 편집기 | 101개 통제 기준(이미 100% 매핑)의 자동 수집 비중 확대 및 사내 정책 맞춤 조정 |
| **Step C (현장 확장)** | P1-5 추가 네이티브 수집기(MySQL/Windows/GCP·Azure) + P1-7 SMTP/부서 스코프 | 수동 입력 비중 최소화 및 현업 부서 협업 운영 완성 |
| **Step D (엔터프라이즈)** | P2-9 SSO(OIDC) + P2-11 Jira/Linear 연동 + P2-10 멀티 테넌시 | 전사·그룹사 표준 GRC 플랫폼으로 확장 |
