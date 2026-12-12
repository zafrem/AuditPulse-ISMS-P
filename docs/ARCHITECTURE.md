# AuditPulse 내부 아키텍처 (멀티 프레임워크 · 리포트 중심)

이 플랫폼의 주 목적은 **리포트를 만들어 내는 것**입니다. 수집, 판정, 법령 처리는 모두 "근거가 분명한 리포트"를 만들기 위한 단계입니다. 이 문서는 SI 프로젝트에서 설치하고 고객 환경에 맞게 고치는 사람을 위해, 데이터가 리포트가 되는 길과 각 구성요소의 책임, 고치는 위치를 설명합니다. 도입 절차와 운영 모델은 `CASE-STUDY.md`, 환경변수와 API 요약은 `README.md`를 참고하세요.

---

## 1. 한눈에 보기

```
 ┌──────────────── 입력 ────────────────┐   ┌─────────── 서버 (Node.js, 단일 프로세스) ───────────┐   ┌──── 출력(리포트) ────┐
 │ 웹 폼 / 파일 업로드 / 구성 파일 import │──▶│ 팩트 병합 (merge.ts) · 증적 AES-256-GCM 암호화        │   │ 진단 리포트           │
 │ 에이전트 (gRPC, 3단계 수집 모드)       │──▶│   자동 수집값 > 수동값, 신선도(freshness.ts)           │──▶│  PDF·Excel·CSV·MD·JSON│
 │  - 직접: AWS / Host / DB·IdP          │   │ 집계 (aggregator.ts): 여러 에이전트 값 → 최악값        │   │ 심사 제출 자료         │
 │  - 허브: DataHub (Splunk·Snowflake)   │   │            │                                          │   │  Excel·MD·JSON        │
 │  - 푸시: Log Receiver (EDR/MDM 등)    │   │            ▼                                          │   │ 법령 점검 체크리스트    │
 └──────────────────────────────────────┘   │ 현황(posture) 저장 ─▶ 규칙 엔진 (evaluator.ts)        │   │  MD·JSON              │
                                            │   105개 규칙(101개 기준 100%) → EvaluationRun 저장     │   │ 법령 대조 분석(AI 보조) │
 ┌──────────────── 법령 ────────────────┐   │   개선 과제(actions.ts) · Slack/Webhook 알림           │   │  MD·JSON              │
 │ laws/*.md · 국가법령정보센터 Open API  │──▶│ 법령 파이프라인: 조문 파싱→스냅샷→Diff→영향 규칙→초안  │   │ 법령 변경 영향도       │
 └──────────────────────────────────────┘   │ 법령 점검 템플릿(공통) ─ 승인 ─▶ 엔진 판정으로 채움     │   │ 통제 커버리지          │
                                            │ Claude API (선택): 템플릿 생성·대조 분석·초안 제안      │   └──────────────────────┘
                                            │ SQLite (data/) · 해시체인 감사 로그 (audit.jsonl)       │
                                            └───────────────────────────────────────────────────────┘
```

핵심 규칙은 하나입니다. **모든 리포트의 판정 근거는 `EvaluationRun`(규칙 엔진의 결과)입니다.** LLM은 이 결과를 바꾸지 않고, 설명·체크포인트 제안만 보탭니다.

---

## 2. 리포트 카탈로그

| 리포트 | API | 형식 | 만드는 코드 | 입력 데이터 | LLM | 권한 |
| --- | --- | --- | --- | --- | --- | --- |
| 진단 리포트 | `GET /api/v1/reports/:evalId?format=` | pdf, xlsx, csv, json, md | `reports/pdf.ts`, `excel.ts`(xlsx·csv), `text.ts`(json·md) | `EvaluationRun`, 법령 기준 | 없음 | 전체 역할 |
| 심사 제출 자료 | `GET /api/v1/certification/package?format=` | xlsx, md, json | `reports/certification.ts` | 최신 `EvaluationRun`, 규칙, 통제 마스터(CSV), 에이전트 관측값, 법령 기준 | 없음 | 관리자·컴플라이언스·감사 |
| 상시 점검 운영 리포트 | `GET /api/v1/reports/continuous?days=30&format=` | xlsx, md, json | `reports/continuous.ts` | 기간 내 평가 추이·Drift, 개선 과제, 증적 만료 일정, 에이전트·수집기 상태, 감사 체인 검증 | 없음 | 전체 역할 |
| 법령 점검 체크리스트 | `GET /api/v1/checklist?format=` | md, json | `engine/lawTemplate.ts` (`fillTemplates`) | 승인된 템플릿 + 최신 `EvaluationRun` | 없음(템플릿 생성 때만) | 관리자·컴플라이언스·감사 |
| 법령·현황 대조 분석 | `POST /api/v1/analysis/law-gap`, `GET /analysis/reports/:id?format=` | md, json | `engine/lawGapAnalysis.ts` | 법령 스냅샷 + 관련 규칙 판정·관측 팩트(익명) | **사용** | 관리자·컴플라이언스 |
| 법령 변경 영향도 | `GET /api/v1/laws/changes` | json (화면 표시) | `engine/lawDiff.ts` | 조문 스냅샷 Diff + 규칙의 법령 참조 | 없음 | 전체 역할 |
| 통제 커버리지 | `GET /api/v1/coverage` | json | `engine/controls.ts` | 활성 규칙 + `frameworks/isms-p/controls.csv` | 없음 | 전체 역할 |
| 멀티 프레임워크 현황·리포트 | `GET /api/v1/frameworks`, `/:id/evaluate`, `/:id/report?format=` | md, json | `engine/frameworks.ts` | 최신 `EvaluationRun` + `frameworks/*/framework.json, controls.csv, crosswalk.json` | 없음 | 전체 역할 |

리포트 대부분은 **LLM 없이** 같은 입력에서 같은 결과를 내는 결정론적 변환입니다. 그래서 인계 후 키가 없어도 리포트를 만들 수 있고, 같은 평가에서 다시 만들면 같은 내용이 나옵니다.

### 2.1 진단 리포트의 내용
`EvaluationRun`의 `summary`(종합 준수율, 상태별 건수, 영역별 요약)와 `results`(규칙별 판정)를 그대로 표현합니다. 규칙별 항목에는 판정 상태, 사유, 관측값과 출처, 데이터 품질 이슈(누락·만료·기본값·수동 재정의), 증적 상태(파일, 만료일, 해시), 법령 조항, 권고 조치가 들어 있습니다. 포맷별 차이는 표현뿐이고 데이터는 같습니다.

### 2.2 심사 제출 자료의 3개 표
1. **관리체계 운영현황**: 준수율, 영역별 현황, 데이터 품질 건수, 에이전트·수집기 상태.
2. **관리체계 명세서**: 활성 규칙(통제코드, 자동화 수준, 사용 팩트, 근거 법령), 적용 법령 버전, 망 구간.
3. **기준별 이행 증적**: 기준 한 행에 자동 판정, 근거, 증적(값·출처·수집 시각·대상 호스트·SHA-256), 첨부 문서, 미비 사항, 수동 제출 칸.

기준 목록은 `frameworks/isms-p/controls.csv`가 있어야 101개 전체가 되고, 없으면 규칙에 연결된 검증 가능한 코드만 나옵니다. 증적이 없는 기준은 값을 만들지 않고 "수동 증적 필요"로 표시합니다.

### 2.3 법령 점검 체크리스트가 만들어지는 길
`templates/<lawId>.approved.json`(회사 공통, 사람이 승인) → 체크포인트의 `ruleIds`로 `EvaluationRun`에서 규칙 판정을 찾음 → 연결된 규칙 중 가장 나쁜 상태를 체크포인트 상태로 사용(미충족·만료 임박·판정 불가·충족) → 규칙이 없으면 "수동 확인"과 증적 안내. 이 과정에 LLM이 없습니다.

---

## 3. 데이터가 리포트가 되는 흐름

1. **입력**: 값은 모두 "팩트"(`schema.ts`의 키)로 들어옵니다. 경로는 웹 폼(`PUT /posture`), 파일 import, 증적 업로드, 에이전트 gRPC 보고입니다.
2. **병합** (`merge.ts`): 자동 수집값이 수동값보다 우선합니다. 신선한 자동값을 수동으로 덮으려면 사유 코드(예: 수집기 오설정, 보완 통제 확인)가 필요하고, 없으면 `PUT /posture`가 409를 반환합니다. 재정의는 30일간 유효합니다.
3. **신선도** (`freshness.ts`): 출처별 유효 기간(에이전트 24시간, 커넥터 7일, 폼·업로드 365일)을 넘기면 값은 "없음"으로 취급되고, 기본값에 머무른 값은 `DEFAULT_VALUE`로 표시됩니다.
4. **집계** (`aggregator.ts`): 여러 에이전트가 같은 팩트를 보고하면 최악값으로 합칩니다(불리언은 AND, 숫자는 최소값, 단 "클수록 나쁜" 키는 최대값, TLS는 가장 낮은 등급, 목록은 교집합).
5. **평가** (`evaluator.ts`): 규칙마다 적용 조건과 평가 조건을 3값 논리로 계산합니다. 입력이 부족하면 `UNKNOWN`입니다. 결과 전체를 `EvaluationRun`으로 SQLite에 저장합니다. 트리거는 현황 변경(`POSTURE_UPDATE`), 규칙 승인(`RULE_APPROVED`), 주기 실행(`SCHEDULED`, 기본 300초), 수동 실행(`MANUAL`), 최초 실행(`INITIAL`)입니다.
6. **리포트**: 위 표의 코드가 최신(또는 지정한) `EvaluationRun`을 읽어 변환합니다. 리포트를 내려받을 때마다 감사 로그에 기록됩니다.

즉 **리포트 품질 = 입력 품질 + 규칙 품질**입니다. 리포트에 `UNKNOWN`이 많다면 평가 엔진이 아니라 입력(수집기, 폼 입력, 증적 등록)이 부족한 것입니다.

---

## 4. 구성요소별 설명

### 4.1 서버 (`server/src`)

| 모듈 | 책임 |
| --- | --- |
| `index.ts` | 앱 조립, `.env` 로드, 주기 평가·에이전트 오프라인 점검·법령 자동 수집 스케줄 시작, gRPC 서버 기동 |
| `routes.ts` | REST API 전체. 모든 라우트에 `authorize(...역할)` |
| `auth.ts` | API 토큰 기반 역할 인증(RBAC). 운영 환경은 토큰 필수 |
| `db.ts` | SQLite 저장소(`data/`). 테이블: 현황 스냅샷, 규칙, 법령 기준, 규칙 초안, 평가 결과, 감사 로그, 메타, 에이전트와 보고·최신 팩트·명령, 법령 스냅샷·변경 이력, LLM 캐시, 분석 리포트 |
| `scheduler.ts` | `ContinuousMonitor`: 주기·이벤트 평가 실행과 저장 |
| `agentManager.ts` | gRPC 서버. 에이전트 등록·인증·보고 수신·Heartbeat·오프라인 판정 |
| `engine/schema.ts`, `extendedControls.ts` | 팩트 정의(키, 타입, 선택지, 단위, 증적 필요 여부) 및 ISMS-P 101개 확장 통제 스키마·규칙 |
| `engine/rules.ts` | 내장 규칙 `INITIAL_RULES`(105개, 101개 기준 100%)와 규칙셋 버전 |
| `engine/evaluator.ts`, `merge.ts`, `freshness.ts`, `aggregator.ts` | 3장의 2~5단계 |
| `engine/actions.ts`, `notifications.ts` | 개선 과제(Action Item) 자동 생성·해소·추적 및 Slack/Webhook 알림 발송 |
| `engine/crypto.ts`, `auditExport.ts`, `provenance.ts` | 증적 AES-256-GCM 암복호화, 감사 로그 해시체인 JSONL 내보내기·검증, 리포트 출처 요약 |
| `engine/inventory.ts` | 운영 시스템 데이터 인벤토리 및 `UNKNOWN` 해소용 수집기 연동 추천 |
| `engine/configParser.ts` | 구성 파일(JSON/YAML) → 팩트 매핑 |
| `engine/lawParser.ts`, `lawDiff.ts`, `lawPipeline.ts`, `lawSync.ts` | 법령 수집·파싱·Diff·영향 규칙·규칙 초안 |
| `engine/lawTemplate.ts` | 법령 점검 템플릿 생성·승인과 회사별 채움 |
| `engine/lawGapAnalysis.ts`, `llm.ts` | Claude 호출, 설정, 사용량 기록, 분석 결과 캐시 |
| `engine/ruleValidation.ts` | 규칙 스키마 검증(규칙 수동 편집·AI 초안 반영 전) |
| `engine/controls.ts`, `engine/frameworks.ts` | 통제 마스터 CSV(`frameworks/*/controls.csv`) 로드, 커버리지 계산, 멀티 프레임워크 Crosswalk 투영·리포트 |
| `engine/policyMapper.ts` | 사내 보안정책 텍스트를 Claude LLM·휴리스틱으로 정형 팩트에 매핑(화이트리스트 검증), 결정론적 대조, 보강 추천 및 `internal-policy` 팩 발행 |
| `reports/*` | 리포트 생성기 |

### 4.2 에이전트 (`agents/src`)
- `baseAgent.ts`가 gRPC 등록, 주기 보고, Heartbeat, 인증 만료 시 재등록을 담당합니다. 각 에이전트는 `Collector[]`만 정의합니다.
- 수집기는 값을 판단할 수 없으면 `CollectorSkip`을 던지고, 이 경우 해당 팩트는 보고되지 않아 서버에서 `UNKNOWN`이 됩니다. 수집기별 상태(OK/WARNING/ERROR)가 Heartbeat로 전달되어 운영현황 리포트에 나옵니다.
- 종류:
  - 클라우드(`collectors/aws.ts`, AWS 읽기 전용 조회)
  - 호스트(`collectors/host.ts`, 설정 파일·점검 결과 파일 읽기)
  - DB·IdP(`collectors/dbLive.ts`, `collectors/idpLive.ts`, `collectors/factsFile.ts`)
  - **DataHub (`datahub-agent.ts` + `collectors/datahub.ts`)**: 회사에 이미 **Splunk(SIEM) 또는 Snowflake(Security Data Lake)** 등 중앙 데이터 허브가 있을 때, 개별 시스템 N개에 직접 붙지 않고 **선언형 YAML 쿼리 팩(`queries/*.yaml`)**으로 집계 결과 1행(`val`, `observed_at`)만 조회해 기존 gRPC `ReportFacts`로 보고합니다.
    - 회사별 스키마 차이는 코드 수정 없이 YAML의 `vars` 치환, 컬럼 매핑(`valueColumn`, `observedAtColumn`), `valueMap`으로 흡수합니다.
    - 실행 전 Read-Only 가드(DML/DDL·파괴적 SPL 차단)와 결과 1행·최대 길이 가드(개인정보 원문 덤프 차단)를 강제하며, `observed_at`이 `maxAgeHours`를 초과하면 업스트림 적재 지연으로 간주해 `UNKNOWN` 처리합니다.
  - **초경량 로그 수신기 (`receiver-agent.ts` + `collectors/logReceiver.ts`)**: 중앙 데이터 레이크가 없는 환경에서 EDR·MDM·VPN·패치·SCM 솔루션이 `POST /events`로 직접 JSON 이벤트를 전송하면, 원문·PII를 버리고 최근 윈도우(기본 24h) 내 소스별 준수 여부만 인메모리 요약해 gRPC로 보고합니다.
- 에이전트가 수집하는 것은 설정 메타데이터와 수치이며, 개인정보 원문과 비밀값은 수집하지 않습니다.

### 4.3 법령 파이프라인
`laws/*.md`(또는 Open API) → 조문 파싱(`## 제N조` 단위) → 스냅샷 버전 저장 → 이전 스냅샷과 조문 해시 비교 → 변경 조문과 연결된 규칙 식별(규칙의 법령 참조 + 문서의 연계 주석) → 규칙 초안(승인 대기) → 영향도 미리보기(Dry-Run) → 사람 승인 시에만 활성 규칙 반영.

### 4.4 법령 점검 템플릿과 LLM
- 템플릿 생성: 공개 법령 조문과 규칙 정의를 Claude에 보내 조문별 요구사항 요약과 체크포인트를 받습니다. 응답에 없는 규칙 ID·팩트 키는 제거하고, 조문 해시가 같으면 재생성하지 않습니다. 사람이 승인해야 승인본이 됩니다.
- 대조 분석: 회사 설정값·판정 결과를 보내므로 설정(`allowCompanyData`)을 켜야만 동작합니다. 회사명, 증적 파일, 개인정보는 보내지 않습니다. 입력이 같으면 캐시된 결과를 쓰고, 호출마다 토큰 사용량을 기록합니다.
- LLM이 없거나 거절·오류가 나면 해당 기능만 결과를 내지 않고, 판정과 나머지 리포트는 영향을 받지 않습니다.

### 4.5 클라이언트 (`client/src`)
React/Vite 대시보드입니다. 판정 현황과 `UNKNOWN`·데이터 품질 목록, 현황 입력 폼(`schema.ts`에서 생성), 법령·템플릿·분석 화면, 에이전트 상태, 감사 로그, 리포트 내려받기 버튼을 제공합니다. API 토큰은 브라우저 `localStorage`에 둡니다.

---

## 5. 평가 결과 데이터 모델 (모든 리포트의 원천)

```
EvaluationRun
 ├─ id, executedAt, trigger, companyName, rulesetVersion, lawBaselineVersion
 ├─ summary: complianceRate, total/applicable/na, pass/warn/partial/fail/unknown 건수, domainSummaries[영역별]
 └─ results[]: RuleEvaluationItem
      ├─ ruleId, ruleVersion, domain, ismspControlCode/Name, title, severity
      ├─ status: PASS | WARN | PARTIAL | FAIL | N/A | UNKNOWN
      ├─ reason                    판정 사유(사람이 읽는 문장)
      ├─ observedFacts{key: value, source}   판정에 쓴 값과 출처
      ├─ dataQuality[]             MISSING | STALE | DEFAULT_VALUE | MANUAL_OVERRIDE
      ├─ evidenceStatus            첨부 여부, 파일명, 승인일·만료일, SHA-256
      ├─ lawReferences[]           법령명·조항·시행일
      └─ remediation               권고 조치
```

SI에서 고객 양식에 맞춰 리포트를 새로 만든다면, 이 구조만 읽으면 됩니다. 평가 엔진 내부를 알 필요가 없습니다.

---

## 6. SI 커스터마이징 가이드

| 하고 싶은 일 | 고치는 위치 | 주의 |
| --- | --- | --- |
| 고객 양식의 새 리포트 형식 추가 | `reports/`에 `EvaluationRun`(필요하면 `CertificationPackage`)을 입력받는 함수를 추가하고 `routes.ts`의 `/reports/:evalId`에 포맷 분기 추가 | 판정 로직을 리포트 코드에 넣지 말 것. 포맷이 달라도 데이터는 같아야 함. 내려받기 감사 로그 유지 |
| 심사 제출 자료의 열·시트 조정 | `reports/certification.ts`의 `buildCertificationPackage`(데이터)와 `generateCertificationExcel`(표현) | 증적이 없는 항목을 값으로 채우지 말 것 |
| 새 점검 항목(규칙) | `engine/rules.ts`(또는 `extendedControls.ts`)에 규칙 추가, 규칙셋 버전(`INITIAL_RULESET_VERSION`) 상향 | `ruleValidation.ts` 검증 통과 필수. 통제코드는 `frameworks/isms-p/controls.csv` 공식 목록 기준으로 매핑. 기존 DB에는 새 규칙만 추가됨 |
| 새 인증·규제 프레임워크 추가 | `frameworks/<id>/`에 `framework.json`, `controls.csv`, `crosswalk.json` 추가 | 코드 수정 없이 `GET /api/v1/frameworks` 및 대시보드에 자동 노출 ([frameworks/README.md](../frameworks/README.md)) |
| 새 입력 항목(팩트) | `engine/schema.ts`에 정의 추가 | 자동 수집 대상이면 `engine/controls.ts`의 자동 수집 목록과 에이전트 수집기도 함께 수정. "클수록 나쁜" 숫자는 `aggregator.ts`의 `MAX_IS_WORST_KEYS`에 등록 |
| 새 자동 수집원 | `agents/src/collectors/`에 `Collector` 추가 또는 DataHub YAML(`queries/*.yaml`)에 쿼리 항목 추가 | 판단 불가는 값을 추측하지 말고 `CollectorSkip`. 수집기 이름은 Heartbeat 상태 키 |
| 회사별 보안 데이터 연동 | 중앙 SIEM/Data Lake가 있으면 `queries/*.yaml` 선언형 쿼리 팩(DataHub), 없으면 `receiver-agent`(Webhook 푸시) 또는 `factsFile.ts`(JSON 파일) 활용 | 허용 팩트 키와 타입만 통과. 관측 시각이 오래되면 값 미보고(`UNKNOWN`) |
| 임계값(예: 점검 주기 일수) 조정 | 규칙의 평가 조건 값 | 회사 정책·법령 근거와 함께 감사 로그·문서에 남길 것 |
| 법령 추가 | `laws/LAW-XXX.md`를 같은 형식(프론트매터 + `## 제N조`)으로 추가 | 조문 번호 규칙(`제6조의2` 등)을 지킬 것. 규칙의 `lawReferences`와 연결 |
| 템플릿 문구 조정 | `templates/<lawId>.draft.json`을 편집해 승인 | 법령 변경 때 변경된 조문만 재생성되므로 수동 편집은 해당 조문이 바뀌면 덮어써질 수 있음 |
| 역할·토큰 정책 | `auth.ts`의 역할 그룹, `AUDITPULSE_API_TOKENS` | 인계 때 토큰 전체 재발급 |

변경 후에는 `npm test`와 세 패키지 `tsc -p <패키지> --noEmit`, `npm run build`를 확인하세요. 리포트 변환은 순수 함수에 가까워서 `EvaluationRun` 고정 입력으로 테스트하기 쉽습니다.

---

## 7. 배포 구성과 운영상 주의

| 항목 | 내용 |
| --- | --- |
| 프로세스 | 서버 1개(HTTP 기본 4000, gRPC 기본 50051)가 대시보드, API, 에이전트 수신, 스케줄을 모두 담당. 클라이언트는 빌드 결과를 서버가 정적으로 서빙 |
| 데이터 | SQLite와 증적 파일이 저장소 루트 `data/` 아래에 있음(경로는 현재 환경변수로 바꿀 수 없음). **백업 대상은 `data/`와 `templates/`** |
| 에이전트 | 대상 호스트별 Node.js 프로세스. 서버와 gRPC로 통신(운영은 TLS/mTLS 권장). 클라우드 에이전트는 읽기 전용 권한만 부여 |
| 네트워크 | 에이전트 → 서버(gRPC) 한 방향. 서버 → 외부는 선택 기능일 때만(Claude API, 국가법령정보센터 API) |
| PDF 한글 | PDF 생성에 한글 글꼴이 필요합니다. 서버가 `AppleGothic`, `NanumGothic`, `Noto Sans CJK` 경로를 찾으므로 **리눅스 서버에는 Nanum 또는 Noto CJK 글꼴을 설치**하세요. 글꼴이 없으면 한글이 깨질 수 있습니다 |
| 주요 환경변수 | `AUDITPULSE_API_TOKENS`, `AGENT_ENROLLMENT_TOKEN`, `GRPC_TLS_CERT/KEY/CA`, `CORS_ORIGINS`, `CONTINUOUS_INTERVAL_SECONDS`, `LAW_API_OC`, `LAW_SYNC_INTERVAL_HOURS`, `ANTHROPIC_API_KEY`, `AUDITPULSE_TEMPLATES_DIR`. 전체는 `README.md`, `.env.example` |
| 감사 로그 | 평가 실행, 리포트 내려받기, 수동 재정의, 규칙 승인, 설정 변경이 `audit_logs`에 쌓임 |
| 단일 인스턴스 | 서버는 한 인스턴스를 전제로 하고(SQLite, 인메모리 스케줄), 이중화·수평 확장은 지원하지 않음 |

---

## 8. 알려진 한계 (아키텍처 관점)

- 한 서버는 한 회사의 현황만 가집니다. 여러 회사를 한 서버에서 다루는 구조는 구현하지 않았습니다.
- 규칙 엔진은 설정값과 수치로 확인 가능한 요건만 판정합니다. 정책·교육·절차 요건은 증적 등록과 수동 확인 체크리스트의 몫입니다.
- AWS·PostgreSQL·Okta·Entra ID·Snowflake·Splunk 수집기와 Claude·법령 Open API 연동은 모의(Mock) 응답 중심으로 테스트되었으며 실운영 환경에서의 통합 검증이 필요합니다.
- 서버 재시작 시 주기 스케줄은 새로 시작하며, 처리 중이던 법령 동기화·분석은 이어서 수행되지 않고 다음 주기에 다시 실행됩니다.

---

## 9. 보강 권장: 로그 관리와 데이터 리니지 등 (외부 시스템 연동)

플랫폼 자체는 SQLite 한 개로 동작하도록 단순하게 만들었습니다. 회사 규모와 심사 요구에 따라 아래 시스템을 붙이면 신뢰성과 추적성이 좋아집니다. **"현재 상태"는 이 코드에 이미 있는 것**, **"권장"은 도입을 제안하는 것**이며 권장 항목은 아직 구현하지 않았습니다. 회사에 이미 쓰는 도구가 있으면 그것을 우선하세요.

| 영역 | 현재 상태 | 부족한 점 | 권장 | 우선순위 |
| --- | --- | --- | --- | --- |
| 로그 관리 | 감사 로그를 SQLite `audit_logs`(시각, 행위자, 행위, 대상, 상세)에 저장하고, **JSON Lines 파일(해시 체인)로도 내보냄(구현됨, 9.1)** | 내보낸 파일은 같은 서버에 있어 서버 관리자가 지울 수 있음(해시 체인은 수정·일부 삭제만 탐지). 외부 보관·검색·알림은 회사 로그 시스템 몫 | 로그 수집기로 **회사의 로그 시스템(SIEM·ELK/OpenSearch·Loki+Grafana 등)에 수집**하도록 연결(내보내기는 구현됨, 수집 연결은 회사 환경에서 설정). 보관은 쓰기 후 변경 불가(WORM/Object Lock) 저장소, 보관 기간은 회사 정책과 법령에 따름. 수동 재정의·승인·토큰 관련 행위는 알림 규칙으로 등록 | 높음 |
| 데이터 리니지 | 리포트 항목에 관측값과 출처, 에이전트 관측의 수집기·대상·수집 시각·증적 해시, 평가의 규칙셋·법령 기준 버전, 법령 스냅샷 해시가 이미 남음 | 이 정보가 흩어져 있어 "이 리포트의 이 값이 어느 수집·어느 입력에서 왔는가"를 한 번에 따라가는 화면·표준 형식이 없음 | **1단계(경량, 구현됨)**: 리포트 한 건마다 평가 ID, 현황 스냅샷 ID, 규칙셋·법령 기준·템플릿 버전, 입력 해시를 묶은 "출처 요약"을 리포트에 함께 출력. **2단계(필요 시)**: 회사에 데이터 카탈로그가 있으면 OpenLineage 이벤트 형식으로 내보내 Marquez, OpenMetadata, DataHub 등에 연결 | 1단계 중간, 2단계 낮음 |
| 증적 파일 저장 | 증적 파일을 **AES-256-GCM으로 암호화**해 `data/evidences`에 저장하고 다운로드 시 SHA-256 검증(구현됨) | 서버 디스크 손상·삭제에 취약, WORM 보관 정책은 외부 스토리지 몫 | 오브젝트 스토리지(버전 관리·Object Lock)로 이중 보관 및 암호화 키(`EVIDENCE_ENCRYPTION_KEY`) 외부 KMS 관리 | 중간 |
| 로그 변조 탐지 | **해시 체인 JSONL + `GET /api/v1/audit-logs/verify` 및 대시보드 검증 버튼(구현됨, 9.1)** | 로컬 파일 전체 교체·삭제는 외부 보관소 없이는 차단 불가 | 외부 로그 시스템 수집분과 주기 대조 및 WORM 보관 | 중간 |
| 비밀 관리 | API 토큰, 에이전트 등록 토큰, Claude 키를 `.env`/환경변수로 받음 | 파일 권한에만 의존, 교체·회수 절차가 수동 | Vault, 클라우드 시크릿 매니저 등에서 환경변수로 주입. 인계 때 일괄 재발급 절차화 | 중간 |
| 인증 | 정적 API 토큰 + 역할 | 퇴사·전보 시 토큰 회수가 수동, 개인별 식별 약함 | 회사 SSO(OIDC)로 로그인하고 역할을 그룹에서 매핑(구현 필요) | 중간 |
| 백업·복구 | 없음(수동) | 데이터 디렉터리와 템플릿 파일을 직접 복사해야 함 | `data/`와 `templates/`를 정기 스냅샷하고 복구 훈련. SQLite 연속 복제 도구 사용도 가능 | 높음 |
| 상태 감시 | 에이전트 Heartbeat와 수집기 상태를 대시보드에 표시 | 서버 프로세스·디스크·평가 지연을 외부에서 감시하는 장치 없음 | 프로세스·포트 감시, 마지막 평가 시각이 N분 넘으면 알림(회사 모니터링 도구 사용) | 중간 |

### 9.1 감사 로그 내보내기 (구현됨)
- 서버는 `addAuditLog` 시점에 같은 내용을 JSON 한 줄로 `<data>/logs/audit.jsonl`(또는 표준 출력)에 추가 기록합니다. 각 줄에는 순번과 이전 줄 해시가 포함되어 `GET /api/v1/audit-logs/verify`로 수정·삭제를 검증합니다. `AUDIT_LOG_EXPORT=file|stdout|off`로 선택합니다. 수집은 회사의 로그 에이전트(Filebeat, Fluent Bit, Promtail 등)가 맡습니다. 서버가 외부 로그 시스템에 직접 연결하지 않으므로 인계 후 장애 지점이 늘지 않습니다.
- 필드는 현재 감사 로그 필드(시각, 행위자, 행위, 대상, 상세)를 그대로 쓰면 됩니다. 상세 필드에 개인정보·비밀값이 들어가지 않는지 점검하세요.
- 최소 알림 대상: `PUT /posture` 수동 재정의, 규칙 승인, `LLM_SETTINGS_CHANGED`(회사 현황 전송 허용 변경), 템플릿 승인, 로그인 실패(`AUTH_FAILED`)와 권한 거부(`PERMISSION_DENIED`, 구현됨).

### 9.2 출처 요약 (구현됨)
모든 리포트(진단 PDF·Excel·MD·JSON, 심사 제출 자료, 체크리스트, 법령 대조 분석)에 아래 출처 요약이 들어갑니다. 평가 입력 해시는 평가 시점에 `EvaluationRun.inputHash`로 기록되며, 이전 버전에서 만든 평가에는 없습니다. 대부분의 "근거 추적" 질문에 이것으로 답할 수 있습니다.

```
평가 ID / 실행 시각 / 트리거
현황 스냅샷 ID / 규칙셋 버전 / 법령 기준 버전 / 템플릿 버전(법령별)
에이전트 관측: 수집기 · 대상 · 수집 시각 · 증적 SHA-256 (심사 제출 자료에는 이미 포함)
```

표준 리니지 도구는 이미 데이터 카탈로그를 운영하는 조직이 아니면 운영 부담이 이득보다 큽니다. 인계 후 회사가 유지할 수 있는 것을 기준으로 선택하세요.

### 9.3 선택 기준
- 회사가 이미 쓰는 도구를 우선합니다. 새 시스템은 인계 후 유지보수 부담이 됩니다.
- 심사에서 요구되는 것은 "누가 언제 무엇을 바꿨는지 사후에 바꿀 수 없게 남아 있는가"와 "리포트 값의 근거를 제시할 수 있는가"입니다. 이 두 가지를 먼저 만족시키세요(로그 외부 보관, 출처 요약).
- 수평 확장·이중화가 필요하면 SQLite 대신 서버형 DB로의 이전이 먼저 필요하며, 이는 현재 구조에 포함되어 있지 않습니다.
