# AuditPulse-ISMS-P

ISMS-P 인증 관련 법령을 수집하고, **자유 서술을 배제한 정형 입력 스키마(웹 폼 · 설정 파일 · 분산 에이전트 · DataHub · Webhook)**를 결정론적 규칙 엔진으로 상시 자동 분석하여 멀티포맷 리포트(웹 대시보드, PDF, Excel, CSV, JSON, Markdown, 심사 제출 패키지)를 생성하는 시스템입니다.

## 문서 안내

| 문서 | 대상 / 목적 |
| --- | --- |
| [README.md](README.md) | 제품 개요, 빠른 시작, 에이전트 선택 가이드, 주요 환경변수 |
| [docs/ISMSP-GUIDE.md](docs/ISMSP-GUIDE.md) | **ISMS-P 기초 가이드** — 제도 개요, 의무 대상, 101개 기준 구조, 준비~갱신 절차, 심사 주의사항 |
| [docs/ISMSP-CATEGORIES.md](docs/ISMSP-CATEGORIES.md) | **ISMS-P 21개 카테고리별 기본 지식** — 영역·카테고리별 핵심 개념, 법령 기준, 대표 증적, 주의사항 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 내부 데이터 흐름, 리포트 카탈로그, 모듈 구성, SI 커스터마이징 가이드 |
| [docs/ROADMAP.md](docs/ROADMAP.md) | SRS 대비 구현 현황(Traceability Matrix), 101개 통제 커버리지, 추가 구현 백로그 |
| [docs/SRS.md](docs/SRS.md) | ISO/IEC/IEEE 29148 기반 소프트웨어 요구사항 명세서 |
| [docs/CASE-STUDY.md](docs/CASE-STUDY.md) | 설계 원칙, 컨설팅·도입·인계 절차, 운영 체크리스트 |
| [queries/README.md](queries/README.md) | Snowflake · Splunk · 범용 HTTP JSON 선언형 YAML 쿼리 팩 작성 가이드 |
| [laws/README.md](laws/README.md) | 로컬 수집 법령·고시 저장소(`laws/*.md`) 안내 |
| [.env.example](.env.example) | 서버·에이전트·DataHub·알림·암호화 전체 환경변수 템플릿 |

---

## 주요 기능

- **결정론적 상시 자동 분석**: 3값 논리(`PASS / WARN / PARTIAL / FAIL / N/A / UNKNOWN`) 규칙 엔진, 현황 변경 즉시 재평가 + 설정 주기 자동 평가, 출처 우선순위(자동값 > 수동값) 및 신선도 검증
- **ISMS-P 101개 공식 기준 100% 매핑**: [docs/ismsp-controls.csv](docs/ismsp-controls.csv) 101개 전체 기준과 105개 내장 규칙(자동 수집 23 + 정형·증적 82, 미검증 0건) 연결, 미충족·만료 임박 항목의 **개선 과제(Action Item)** 자동 생성·해소 추적
- **3단계 유연한 자동 수집 아키텍처**: [proto/auditpulse_agent.proto](proto/auditpulse_agent.proto) 기반 gRPC Agent Manager(`50051`) + 보수적 집계(Worst-Case Aggregation)
  1. **직접 수집 에이전트**: Cloud(AWS), Host(Linux), DB·IdP(PostgreSQL·Okta·Entra ID·팩트 파일)
  2. **DataHub 통합 수집기**: Splunk · Snowflake · 범용 HTTP JSON에서 선언형 YAML 쿼리 팩으로 집계 결과만 수집
  3. **초경량 로그 수신기(Webhook)**: SIEM/Data Lake 없이 EDR·MDM·VPN·패치·SCM 이벤트를 `POST /events`로 수신해 요약 보고
- **법령 파이프라인 & HITL 승인**: `laws/*.md` 및 국가법령정보센터 Open API(`LAW_API_OC`) 조문 수집 → 스냅샷·조문 Diff → 영향 규칙 식별 → AI 초안(선택) → Dry-Run → 관리자 승인
- **보안 · 감사 · 알림**: 역할 기반 인증(RBAC), 감사 로그 SQLite + 해시체인 JSONL 내보내기 및 변조 검증, 증적 파일 **AES-256-GCM** 암호화 저장 및 SHA-256 검증 다운로드, Slack/Webhook 실시간 알림
- **멀티포맷 리포트 & 출처 요약**: 진단 리포트(PDF·Excel·CSV·JSON·MD), 심사 제출 패키지(3시트 Excel·MD), **상시 점검 운영 리포트**(기간 추이·상태 이탈 Drift·개선과제 지연·증적 만료 캘린더·에이전트 가동성, 4시트 Excel·MD·JSON), 법령 점검 체크리스트, AI 법령 대조 분석 — 모든 리포트에 평가 입력·결과 해시 및 기준 버전 출처 포함

---

## 화면

시연용 샘플 데이터 기준 화면입니다(실제 회사 데이터 아님).

| 대시보드 · 리포트 | 정형 현황 입력 |
| --- | --- |
| ![대시보드](docs/screenshots/dashboard.png) | ![정형 현황 입력](docs/screenshots/posture.png) |

**데이터 인벤토리와 연동 추천** — 운영 시스템을 등록하면 어떤 수집기를 연동해야 `UNKNOWN` 규칙이 해소되는지 우선순위와 함께 안내합니다.

![데이터 인벤토리](docs/screenshots/inventory.png)

| 에이전트 | 법령 · 규칙 | 감사 로그 |
| --- | --- | --- |
| ![에이전트](docs/screenshots/agents.png) | ![법령·규칙](docs/screenshots/laws.png) | ![감사 로그](docs/screenshots/audit.png) |

---

## 빠른 시작

```bash
# 1. 의존성 설치
npm install

# 2. 빌드 및 서버 실행 (HTTP http://localhost:4000 + gRPC 0.0.0.0:50051 동시 기동)
npm run build
npm start

# 3. (별도 터미널) 수집 에이전트 실행 — 회사 환경에 맞게 선택
npm run agents:once                                                             # 시연용 데모 1회 수집
npm run agents:demo                                                             # 시연용 데모 상시 연결
npm run agents                                                                  # 실수집 (AWS / Linux Host / DB·IdP)
AGENT_DATAHUB_QUERY_PACK=queries/snowflake.example.yaml npm run agents:datahub:validate # DataHub YAML 사전 검증
AGENT_DATAHUB_QUERY_PACK=queries/snowflake.example.yaml npm run agents:datahub  # DataHub 상시 수집
npm run agents:receiver                                                         # 초경량 Webhook 수신기 (기본 127.0.0.1:5055)
```

개발 모드(API `4000` + Vite `5173` 핫 리로드) 및 테스트:

```bash
npm run dev
npm test
```

---

## 수집 에이전트 선택 가이드

모든 수집기는 **판단할 수 없는 항목을 추측해 보고하지 않습니다**(서버에서 `UNKNOWN` 처리). 수집기별 상태(`OK / WARNING / ERROR`)는 Heartbeat로 전달되어 대시보드에서 확인할 수 있으며, 개인정보 원문과 비밀값은 수집하지 않습니다.

| 수집 방식 | 에이전트 | 수집 대상 | 적합한 환경 / 비고 |
| --- | --- | --- | --- |
| **직접 수집** | Cloud (AWS) | IAM 비밀번호·MFA·미사용 자격증명·액세스 키, S3 퍼블릭 차단, CloudTrail 보관, ELB TLS, 보안그룹 개방, EBS/RDS 암호화, KMS 교체, GuardDuty | 읽기 전용 AWS 권한(`AWS_REGION`). 다중 리전은 리전별 실행 시 서버가 최악값 집계 |
| **직접 수집** | Host (Linux) | pwquality, nginx/Apache TLS, ClamAV(`AGENT_ANTIMALWARE_CHECK_CMD`), SSH root 로그인, NTP, 방화벽(firewalld/ufw), 취약점·백업 복구 리포트 경과일 | 대상 Linux 서버 직접 설치. 점검 결과 파일 경로(`AGENT_VULN_SCAN_REPORT_PATH`, `AGENT_BACKUP_RESTORE_REPORT_PATH`) 지원 |
| **직접 수집** | DB · IdP | PostgreSQL TLS·접속기록 보관일(`AGENT_PG_DSN`), Okta 비밀번호·MFA·미사용 계정, Entra ID MFA, 운영자 점검 JSON 팩트 파일(`AGENT_*_FACTS_PATH`) | 메타데이터만 읽기 전용 조회. 팩트 파일은 `AGENT_FACTS_MAX_AGE_HOURS`(기본 48h) 초과 시 `UNKNOWN` |
| **중앙 허브** | DataHub (Splunk · Snowflake · HTTP JSON) | 사내 보안 데이터 레이크·SIEM에 적재된 모든 ISMS-P 팩트 | **SIEM/Data Lake 보유 시 권장.** 코드 수정 없이 선언형 YAML([queries/README.md](queries/README.md))로 회사별 테이블·인덱스·코드값 매핑. Read-Only·1행 집계·`observed_at` 신선도 가드 내장 |
| **초경량 푸시** | Log Receiver (Webhook) | EDR(`antimalware_auto_update`), MDM(`endpoint_encryption_and_mdm_enforced`), VPN MFA, 패치 SLA, SCM 시크릿 스캔 | **SIEM/Data Lake가 없을 때.** `POST /events`로 보안 제품 JSON을 받아 원문은 버리고 단말 해시별 요약만 gRPC 보고 |

> **참고**: AWS CloudTrail 보관기간은 관리 이벤트 기준이므로, 애플리케이션 개인정보 접속기록 보관기간은 DB 실수집기·DataHub·팩트 파일 등 별도 수집원을 연동해야 합니다.

---

## 핵심 운영 기능 요약

- **법령 파이프라인**: `laws/*.md`(또는 `LAW_API_OC` Open API) → 조문 파싱 → 버전 스냅샷 → 조문 Diff → 영향 규칙 식별 → 규칙 초안(`PENDING`). 평가 조건을 자동 도출하지 못한 초안은 `PATCH /api/v1/laws/proposals/:id`로 편집·검증 후에만 승인 가능합니다.
- **법령 점검 템플릿 (공용) & 체크리스트**: `templates/<lawId>.draft|approved.json`은 회사 무관 공통 체크포인트를 관리하며, `GET /api/v1/checklist`는 승인본에 규칙 엔진 판정을 채워 LLM 호출 없이 생성합니다.
- **법령·현황 대조 분석 (Claude API, 선택)**: `ANTHROPIC_API_KEY`는 `.env`로만 받으며 UI/API에 노출되지 않습니다. `GET/PUT /api/v1/settings/llm`에서 `allowCompanyData`를 켠 경우에만 익명 설정값·판정 결과를 전송하며(회사명·증적·PII 제외), 최종 판정은 항상 규칙 엔진입니다.
- **감사 로그 해시체인 & 출처 요약**: 감사 로그는 SQLite와 `<data>/logs/audit.jsonl`(`AUDIT_LOG_EXPORT=file`)에 해시체인으로 기록되며 `GET /api/v1/audit-logs/verify`(UI 검증 버튼 포함)로 위변조를 탐지합니다. 401/403 인증·권한 실패도 감사 로그에 기록됩니다.
- **데이터 인벤토리 & 연동 추천**: 운영 시스템을 등록하면 `GET /api/v1/inventory/recommendations`가 `UNKNOWN` 규칙 해소를 위한 수집기 연동 우선순위와 실행 명령을 추천합니다.
- **통제항목 커버리지 & 개선 과제**: `GET /api/v1/coverage`가 `docs/ismsp-controls.csv` 101개 기준 대비 규칙 연결률을 보고하며, `action_items`(`/api/v1/actions`)가 미충족·만료 임박 항목의 담당자·기한·해소를 자동 추적합니다.

---

## 주요 환경변수

전체 목록과 예시 값은 [.env.example](.env.example)을 참고하세요.

| 분류 | 환경변수 | 설명 |
| --- | --- | --- |
| **서버 · 인증** | `PORT`, `AUDITPULSE_API_TOKENS`, `CORS_ORIGINS` | HTTP 포트(기본 `4000`), RBAC 토큰(`이름:ROLE:토큰`, 운영 필수), 허용 출처 |
| **gRPC · 에이전트** | `AGENT_ENROLLMENT_TOKEN`, `GRPC_TLS_CERT/KEY/CA`, `AGENT_TLS_*` | 에이전트 등록 토큰(운영 시 기본값 금지) 및 gRPC TLS/mTLS |
| **평가 · 감사 · 암호화** | `CONTINUOUS_INTERVAL_SECONDS`, `AUDIT_LOG_EXPORT`, `EVIDENCE_ENCRYPTION_KEY` | 상시 평가 주기(기본 `300`초), 감사 로그 JSONL 내보내기, 증적 AES-256-GCM 키 |
| **법령 · AI (선택)** | `LAW_API_OC`, `LAW_SYNC_INTERVAL_HOURS`, `ANTHROPIC_API_KEY`, `LAW_LLM_MODEL` | 국가법령정보센터 Open API 키, 법령 동기화 주기(기본 `24`h), Claude API 키 및 모델 |
| **알림 (선택)** | `ALERT_WEBHOOK_URL`, `ALERT_CHANNEL_TYPE` | Slack/Generic Webhook 실시간 알림(미설정 시 DRY_RUN 테스트 가능) |
| **DataHub / 수신기** | `AGENT_DATAHUB_QUERY_PACK`, `SNOWFLAKE_*`, `SPLUNK_*`, `DATAHUB_HTTP_*`, `AGENT_RECEIVER_*` | 선언형 YAML 쿼리 팩 경로, DataHub 인증 정보, 초경량 Webhook 수신 포트·토큰 |
