# AuditPulse-ISMS-P

ISMS-P 인증 관련 법령을 수집하고, **자유 서술을 배제한 정형 입력 스키마(웹 폼 + JSON/YAML 설정 + 클라우드 커넥터)**를 결정론적 규칙 엔진으로 상시 자동 분석하여 멀티포맷(웹 대시보드, PDF, Excel, CSV, JSON, Markdown) 리포트를 생성하는 시스템입니다.

- 요구사항 명세서: [docs/SRS.md](docs/SRS.md)

## 주요 기능 (MVP)
- **상시 자동 분석 스케줄러**: 현황 변경 시 즉시 재평가 + 설정 주기(30초/5분/1시간/24시간) 자동 평가 및 증적 만료 임박(`WARN`) 감지
- **gRPC/Protobuf 분산 에이전트 수집**: [proto/auditpulse_agent.proto](proto/auditpulse_agent.proto) 기반 중앙 Agent Manager(`50051`) + 3개 분산 에이전트(**Cloud AWS**, **Host OS**, **DB·IdP**) + 보수적 집계(Worst-Case Aggregation) 및 원인 호스트 추적
- **정형 현황 입력 (Schema-Driven)**: 기업 프로필(5만 명 이상·고유식별정보·클라우드·위탁·국외이전 여부)에 따른 적용 규칙 자동 분기(`N/A` 처리), JSON/YAML 설정 업로드, 증적 SHA-256 해시 및 유효기간 관리
- **로컬 Markdown 법령 저장소 & HITL 승인**: `laws/*.md` 기반 법령 동기화(추후 `LAW_API_OC` 등록 시 Open API 자동 전환) + 개정 감지 시뮬레이션 → 규칙 초안 → Dry-Run → 관리자 승인
- **5종 리포트 즉시 추출**: 웹 대시보드(HTML), PDF(한글 지원), Excel(`.xlsx` 다중 시트), CSV(UTF-8 BOM), JSON, Markdown

## 화면

시연용 샘플 데이터로 찍은 화면입니다(실제 회사 데이터 아님).

| 대시보드 · 리포트 | 정형 현황 입력 |
| --- | --- |
| ![대시보드](docs/screenshots/dashboard.png) | ![정형 현황 입력](docs/screenshots/posture.png) |

**데이터 인벤토리와 연동 추천** — 운영 시스템을 등록하면 어떤 수집기를 연동해야 UNKNOWN 규칙이 해소되는지 우선순위와 함께 추천합니다.

![데이터 인벤토리](docs/screenshots/inventory.png)

| 에이전트 | 법령 · 규칙 | 감사 로그 |
| --- | --- | --- |
| ![에이전트](docs/screenshots/agents.png) | ![법령·규칙](docs/screenshots/laws.png) | ![감사 로그](docs/screenshots/audit.png) |

## 빠른 시작

```bash
# 1. 의존성 설치
npm install

# 2. 빌드 및 실행 (HTTP http://localhost:4000 + gRPC 0.0.0.0:50051 동시 기동)
npm run build
npm start

# 3. (별도 터미널) 분산 에이전트 실행
npm run agents:once    # 시연용 데모 데이터로 3개 에이전트 일괄 1회 수집 후 종료 (실제 환경 점검 아님)
npm run agents:demo    # 시연용 데모 데이터 상시 연결 모드
npm run agents         # 실수집 모드 (Cloud: AWS 읽기 전용 API / Host: 로컬 설정 점검). DB·IdP는 미구현
```

개발 모드(API `4000` + Vite `5173` 핫 리로드):
```bash
npm run dev
```

테스트 실행:
```bash
npm test
```

## 실수집 에이전트
기본 실행은 실제 환경을 점검하며, **판단할 수 없는 항목은 값을 만들어 보고하지 않습니다**(서버에서 `UNKNOWN` 처리). 수집기별 상태(OK/WARNING/ERROR)는 Heartbeat로 전달되어 대시보드 에이전트 화면에서 확인할 수 있습니다.

| 에이전트 | 수집 항목 | 비고 |
| --- | --- | --- |
| Cloud (AWS) | 비밀번호 정책, 루트·콘솔 사용자 MFA, S3 계정 퍼블릭 차단, CloudTrail 보관기간(S3 수명주기), 외부 LB 최소 TLS | 기본 AWS 자격증명 체인, **읽기 전용** 권한만 필요 (`AWS_REGION`) |
| Host (Linux) | pwquality 비밀번호 정책, nginx/Apache TLS 프로토콜, ClamAV 시그니처 최신성 | 백신이 ClamAV가 아니면 `AGENT_ANTIMALWARE_CHECK_CMD`(종료코드 0=정상) 지정 |
| Cloud (AWS) 확장 | 보안그룹 관리·DB 포트 인터넷 개방, EBS·RDS 저장 암호화, KMS 키 자동 교체, 미사용 자격증명·액세스 키 사용 기간, GuardDuty 활성화 | 단일 리전 기준. 여러 리전은 `AWS_REGION`별로 에이전트를 실행(서버가 최악값 집계) |
| Host 확장 | SSH root 직접 로그인(`PermitRootLogin`), NTP 시각 동기화(`timedatectl`), 방화벽(firewalld/ufw) | 지시어·도구가 없으면 판단 불가로 보고하지 않음 |
| DB·IdP (팩트 파일) | 접속기록 보관·점검, 암호화 필드, 파기 배치, 접근권한 검토·퇴사자 회수 | 운영자 점검 도구가 만든 JSON을 읽음: `AGENT_DB_AUDIT_FACTS_PATH`, `AGENT_DB_ENCRYPTION_FACTS_PATH`, `AGENT_DB_RETENTION_FACTS_PATH`, `AGENT_IDP_REVIEW_FACTS_PATH` (`{observedAt, target, facts:{키:값}}`, 허용 키만 통과, `AGENT_FACTS_MAX_AGE_HOURS` 기본 48h 초과 시 미보고 → UNKNOWN) |
| Host (점검 결과) | 취약점 점검·백업 복구 테스트 경과일 | `AGENT_VULN_SCAN_REPORT_PATH`(JSON `scannedAt` 또는 파일 mtime), `AGENT_BACKUP_RESTORE_REPORT_PATH`(JSON `restoredAt`) |
| DB·IdP | (미구현) | 시연 데이터는 `--demo`로만 실행 |

> 확장 규칙(`RULE-TECH-013`~`021`)의 통제항목 코드는 공식 인증기준 대조 전까지 `TBD`이고 법령 근거는 비어 있습니다. 미사용 자격증명·키 교체 임계값(90일)은 내부 기준 예시이며 정책에 맞게 조정하세요. 이 항목들은 기본값이 없어 수집·입력 전에는 `UNKNOWN`입니다.

> CloudTrail 보관기간은 AWS 관리 이벤트 로그 기준이며 애플리케이션 접속기록과 다릅니다. 접속기록 보관기간은 별도 수집원(DB·애플리케이션)이 필요합니다.

## 환경변수 설정 (선택)
`.env.example`을 참고하여 필요 시 환경변수를 지정할 수 있습니다.
- `PORT`: 서버 포트 (기본 `4000`)
- `AUDITPULSE_API_TOKENS`: REST API 토큰·역할 (`이름:ROLE:토큰`, 쉼표 구분). 운영(`NODE_ENV=production`)에서는 필수이며, 대시보드는 최초 접속 시 토큰을 입력받습니다.
- `AGENT_ENROLLMENT_TOKEN`: 에이전트 등록 토큰 (운영에서 기본값 금지)
- `GRPC_TLS_CERT` / `GRPC_TLS_KEY` / `GRPC_TLS_CA`: gRPC TLS·mTLS (운영 필수), 에이전트는 `AGENT_TLS_*`
- `CONTINUOUS_INTERVAL_SECONDS`: 상시 자동 분석 주기(초, 기본 `300`)
- `LAW_API_OC`: 국가법령정보센터 Open API 인증키 (PIPA·ICNA 조문을 API로 수집, 실패 시 지수 백오프 후 로컬 Markdown 폴백. 미설정 시 로컬 Markdown만 사용)
- `LAW_SYNC_INTERVAL_HOURS`: 법령 자동 수집 주기(기본 24, 0이면 비활성)
- `ANTHROPIC_API_KEY`: Claude API 키. 설정 시 조문 변경 요약·규칙 조건 제안에 사용(`LAW_LLM_MODEL`로 모델 변경, 기본 `claude-opus-5-5`). 저장소 루트 `.env`에 두면 서버가 읽는다(Git 제외). 공개 법령 조문과 규칙 정의만 전송하며 회사 현황은 보내지 않음. 제안은 스키마 검증을 통과해야 반영되고 승인은 항상 사람이 함

### 법령·현황 대조 분석 (Claude API)
제품 화면(법령 탭)의 "법령·현황 대조 분석"에서 설정하고 실행한다. API 키는 `.env`의 `ANTHROPIC_API_KEY`로만 받으며 화면·API에 노출되지 않는다. 설정(`GET/PUT /api/v1/settings/llm`, 변경은 SYSTEM_ADMIN): 사용 여부, 모델(기본 `claude-opus-5-5`), 추론 강도, **회사 현황 전송 허용(기본 꺼짐)**. 허용하면 설정값·엔진 판정 결과가 Claude API로 전송된다(회사명·증적 파일·개인정보 제외). 결과는 조문별 부합 여부·차이·체크포인트이며 Markdown으로 내려받을 수 있다. 최종 판정은 규칙 엔진이고 AI 결과는 참고용이다.

### 감사 로그 내보내기와 출처 요약
- 감사 로그는 DB뿐 아니라 JSON Lines 파일(`AUDIT_LOG_EXPORT=file`이 기본, `<data>/logs/audit.jsonl`)로도 남는다. 각 줄은 이전 줄 해시에 연결되어, 수정·삭제하면 `GET /api/v1/audit-logs/verify`가 탐지한다(DB의 마지막 로그와도 대조해 끝부분 삭제를 잡는다). 회사의 로그 수집기가 이 파일을 외부 보관소로 가져가게 하면 서버 관리자가 지워도 기록이 남는다. 해시 체인은 변조 탐지용이므로 외부 수집분과의 대조를 함께 하라.
- 리포트(진단 PDF·Excel·MD·JSON, 심사 제출 자료, 체크리스트, 법령 대조 분석)에는 **출처 요약**이 들어간다: 평가 ID, 현황 스냅샷 ID, 평가 입력 해시, 결과 해시, 규칙셋·법령 기준 버전, 법령 스냅샷과 승인 템플릿 버전. 입력 해시는 평가 시점에 기록되므로 이전 버전에서 만든 평가에는 없다.

### 데이터 인벤토리와 연동 추천
- **데이터 인벤토리** 탭에서 운영 시스템(AWS 계정, 서버, DB, IdP 등)을 등록하면 `GET /api/v1/inventory/recommendations`가 시스템별로 연동할 수집기, 실행 명령, 준비물, 연동 시 판정 근거가 채워지는 UNKNOWN 규칙을 우선순위와 함께 알려준다. 개인정보 처리 여부·운영 환경·미연동 여부가 우선순위에 반영된다.
- 수집기가 없는 유형(Windows, GCP, Azure, 웹 앱 등)은 "수동 증적"으로 표시하고, 어떤 수집기로도 채울 수 없는 팩트는 수동 입력 대상으로 따로 보여준다. 인벤토리에 없는 유형인데 누락 팩트를 채울 수 있다면 등록을 제안한다.
- 에이전트는 유형 기준으로 대응시키므로 같은 유형의 시스템이 여러 개일 때는 등록된 에이전트 수와 비교해 "일부 연동"으로 표시한다. 인벤토리는 서버 안에만 저장되며 Claude API로 보내지 않는다. 추천은 안내일 뿐 판정은 규칙 엔진이 한다.
- 인증 실패(401)와 권한 거부(403)는 감사 로그에 `AUTH_FAILED`·`PERMISSION_DENIED`로 남는다(토큰 값은 기록하지 않고, 같은 출처의 401은 1분에 한 번만 기록).

### 법령 점검 템플릿 (여러 회사 공용)
`templates/<lawId>.draft|approved.json`에 회사와 무관한 조문별 요구사항·체크포인트를 둔다. `POST /templates/generate`가 Claude로 만들되(공개 법령·규칙 정의만 전송) 조문 해시가 같으면 재생성하지 않고, 사람이 `POST /templates/:lawId/approve`로 승인하면 승인본이 된다. 회사별 체크리스트(`GET /checklist?format=json|md`)는 승인본에 규칙 엔진 판정을 채워 만들며 LLM을 호출하지 않는다. 템플릿 경로는 `AUDITPULSE_TEMPLATES_DIR`. 회사 데이터는 서버 데이터 디렉터리(`data/`)에만 있어 회사마다 따로 설치하는 방식에 맞고, 데이터 디렉터리를 회사별로 나누면 한 서버 다중 회사로도 확장할 수 있다. 법령-현황 대조 분석은 같은 입력이면 이전 결과를 재사용하고, 누적 토큰 사용량은 `GET /settings/llm`의 `usage`로 확인한다.

### 법령 파이프라인
`laws/*.md`(또는 Open API) → 조문 파싱 → 조문 스냅샷 버전 저장 → 조문 단위 Diff(신설·개정·삭제) → 영향 규칙 식별(규칙 `lawReferences` + 문서의 연계 주석) → 규칙 초안(PENDING). 평가 조건을 자동 도출하지 못한 초안은 `PATCH /laws/proposals/:id`로 편집·검증한 뒤에만 승인할 수 있다. 변경 이력은 `GET /laws/changes`.

### 통제항목 커버리지
공식 통제항목 목록을 `docs/ismsp-controls.csv`(`code,name,domain`)로 두면 `GET /coverage`가 규칙 연결률·자동수집 분류·마스터에 없는 코드(`TBD` 포함)를 보고한다. 목록이 없으면 코드 검증은 수행하지 않는다.
- `ANTHROPIC_API_KEY`: 법령 Diff 요약 보조용 Claude API 키 (공개 법령 텍스트만 전송, 사내 현황·증적 미전송)
