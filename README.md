# MCT PRO

PT(퍼스널 트레이닝) 회원 관리 · 셀프 체크인 웹앱입니다. 별도 빌드 없이 동작하는 정적 HTML 파일과 Supabase 체크인 동기화용 SQL 스키마로 구성되어 있습니다.

## 파일 구성

| 파일 | 설명 |
| --- | --- |
| `index.html` | 기본 주소(`/`)로 접속했을 때 열리는 트레이너 페이지 (`trainer.html`과 동일) |
| `trainer.html` | 국문 트레이너 페이지 — 회원 관리, 운동/식단 코칭, 체중·걸음수·섭취 칼로리 7일 추이 그래프, 체형평가, 클라우드 동기화 설정 |
| `checkin.html` | 국문 회원 체크인 페이지 — 체중·걸음수·섭취 칼로리·컨디션·메모 입력 |
| `trainer-en.html` | 영문 트레이너 페이지 (English trainer page) |
| `checkin-en.html` | 영문 회원 체크인 페이지 (English check-in page) |
| `supabase-schema.sql` | Supabase SQL Editor에서 1회 실행하는 체크인 동기화 스키마 (테이블·RLS 정책·트리거) |

## Netlify 배포

1. Netlify에서 **Add new site → Import an existing project → GitHub**를 선택하고 이 저장소(`mct-pro`)를 연결합니다.
2. 설정은 아래 그대로 두면 됩니다.
   - Branch: `main`
   - Build command: (없음)
   - Publish directory: `/`
3. 배포가 끝나면 `https://<사이트이름>.netlify.app/` 로 트레이너 페이지가 열립니다.
   - 트레이너: `/trainer.html` (또는 `/`)
   - 회원 체크인: 트레이너 페이지의 **체크인 링크 복사**로 만든 링크 사용
   - 영문: `/trainer-en.html`, `/checkin-en.html`

## Supabase 설정

1. Supabase 프로젝트의 **SQL Editor → New query**에 `supabase-schema.sql` 전체를 붙여넣고 실행합니다.
2. **Project Settings → API**에서 Project URL과 `anon` public key를 복사해 트레이너 페이지의 **클라우드 동기화 설정**에 입력합니다.
3. `service_role` 비밀 키는 절대 HTML 파일이나 링크에 넣지 마세요. 이 앱은 `anon` 키만 사용합니다.

## 보안 참고

- 이 저장소는 공개되어 있으므로 실제 Project URL, API 키, 회원별 체크인 토큰, 회원 개인정보를 파일에 직접 적지 마세요. 해당 값들은 각 사용자의 브라우저(localStorage)에만 저장됩니다.
- 회원 체크인 데이터는 Supabase RLS(행 수준 보안)로 회원별 토큰(`x-checkin-token`)이 일치하는 행만 조회·저장할 수 있습니다.

---

## English

MCT PRO is a static HTML web app for personal-training member management and self check-in, backed by a Supabase schema for check-in sync.

| File | Description |
| --- | --- |
| `index.html` | Trainer page served at the site root (same as `trainer.html`) |
| `trainer.html` / `trainer-en.html` | Trainer pages (Korean / English) |
| `checkin.html` / `checkin-en.html` | Member check-in pages (Korean / English) |
| `supabase-schema.sql` | One-time Supabase SQL schema (tables, RLS policies, triggers) |

Deploy on Netlify with no build command and publish directory `/`. Never commit real API keys, project URLs, member tokens, or personal data to this repository.
