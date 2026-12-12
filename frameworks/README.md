# AuditPulse 프레임워크 팩 (`frameworks/`)

AuditPulse는 **「한 번 수집하고 여러 기준에 동시 대응(Collect Once, Comply Many)」** 원칙을 따릅니다.
에이전트·DataHub·Webhook·정형 폼으로 수집한 정규화 팩트와 규칙 평가 결과는 중앙 코어가 유지하고, 각 인증·규제·사내 내규는 `frameworks/<framework-id>/` 아래의 **플러그인형 프레임워크 팩**으로 분리합니다.

## 기본 내장 프레임워크 팩

| 팩 ID | 인증 / 규제명 | 상태 | 기초 가이드 · 구성 파일 |
| --- | --- | --- | --- |
| [`isms-p`](isms-p/) | **ISMS-P** *(메인 · 101개 공식 기준)* | 기본 내장 (100% 매핑) | [기초 가이드](isms-p/docs/GUIDE.md) · [21개 카테고리](isms-p/docs/CATEGORIES.md) · `controls.csv` |
| [`iso27001`](iso27001/) | **ISO/IEC 27001:2022** *(Annex A 핵심 25개)* | Crosswalk 자동 매핑 | [기초 가이드](iso27001/docs/GUIDE.md) · `controls.csv` · `crosswalk.json` |
| [`soc2`](soc2/) | **SOC 2 Type II** *(TSC 핵심 18개)* | Crosswalk 자동 매핑 | [기초 가이드](soc2/docs/GUIDE.md) · `controls.csv` · `crosswalk.json` |
| [`csap`](csap/) | **CSAP** *(공공 클라우드 핵심 18개)* | Crosswalk 자동 매핑 | [기초 가이드](csap/docs/GUIDE.md) · `controls.csv` · `crosswalk.json` |
| [`efsr`](efsr/) | **금융권 전자금융감독규정** *(핵심 의무 20개)* | Crosswalk 자동 매핑 | [기초 가이드](efsr/docs/GUIDE.md) · `controls.csv` · `crosswalk.json` |
| [`pci-dss`](pci-dss/) | **PCI-DSS v4.0** *(12대 요구사항)* | Crosswalk 자동 매핑 | [기초 가이드](pci-dss/docs/GUIDE.md) · `controls.csv` · `crosswalk.json` |
| `internal-policy` | **사내 보안정책 기준선** *(사용자 생성)* | 대시보드 **사내 정책 매핑 (AI)** 탭에서 원클릭 발행 | `framework.json`, `controls.csv`, `crosswalk.json` 자동 생성 |

> 각 인증 제도의 차이점과 선택 우선순위는 [docs/FRAMEWORKS-OVERVIEW.md](../docs/FRAMEWORKS-OVERVIEW.md)를 참고하세요.

---

## 새 인증 · 규제 · 사내 내규 팩 추가 방법 (코드 수정 불필요)

예를 들어 **CSAP**, **PCI-DSS**, **전자금융감독규정**, **사내 보안 기준선**을 추가하려면 `frameworks/<id>/` 디렉터리에 아래 3개 파일만 두면 서버가 자동으로 인식하여 `GET /api/v1/frameworks` 및 대시보드에 노출합니다.

```
frameworks/my-standard/
├── framework.json   # 메타데이터 (id, name, shortName, version, domains, controlsFile, crosswalkFile)
├── controls.csv     # 통제항목 목록 (헤더: code,name,domain — 영숫자·점·하이픈 코드 지원)
└── crosswalk.json   # { "<controlCode>": ["RULE-TECH-001", ...] } — 기존 규칙 ID 매핑
```

### `framework.json` 예시
```json
{
  "id": "csap",
  "name": "CSAP (클라우드 보안인증)",
  "shortName": "CSAP",
  "version": "2026-starter",
  "jurisdiction": "KR",
  "category": "certification",
  "description": "공공 클라우드 보안인증 핵심 통제 매핑 팩",
  "controlsFile": "controls.csv",
  "crosswalkFile": "crosswalk.json",
  "domains": ["1. 관리체계", "2. 기술적 보호조치", "3. 공공 추가요건"]
}
```

### `crosswalk.json` 동작 방식
- 각 통제 코드에 연결된 AuditPulse 규칙들의 최신 판정 결과(`EvaluationRun`)를 **보수적 최악값(Worst-Case)** 기준으로 투영합니다(`FAIL > UNKNOWN > PARTIAL > WARN > PASS > N/A`).
- `crosswalk.json`에 매핑되지 않은 통제는 거짓 충족을 만들지 않고 `UNMAPPED`로 표시됩니다.
- `isms-p`처럼 기본 규칙의 `ismspControlCode`로 직접 연결되는 팩은 `crosswalkFile` 없이도 자동 매핑됩니다.
