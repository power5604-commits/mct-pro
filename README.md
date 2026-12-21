# MCT PRO

PT(퍼스널 트레이닝) 회원 관리 · 셀프 체크인 웹앱입니다. 별도 빌드 없이 동작하는 정적 HTML 파일과 Supabase 체크인 동기화용 SQL 스키마로 구성되어 있습니다.

## 파일 구성

| 파일 | 설명 |
| --- | --- |
| `index.html` | 기본 주소(`/`)로 접속했을 때 열리는 트레이너 페이지 (`trainer.html`과 동일) |
| `trainer.html` | 국문 트레이너 페이지 — 4탭(PT·매크로 / 운동일지 / 체형평가 6컷 / 칼로리 계산기). 회원 관리, **`관리 회원 | 🆕 OT 예약` 탭(로그인 전 OT/상담 신청자 조회 · 📅 구글 캘린더 추가 · ✅ 원클릭 회원 전환 · 상담 완료/삭제)**, **`다음 회차 목표 1줄` 카드(회원 재등록 리포트의 2단계 로드맵에 그대로 표시)**, **🔐 트레이너 로그인(Supabase Auth) + `pt_clients` 클라우드 명부 동기화**, 회원 상태 필터 4종(전체·미체크인·칼로리 이탈·재등록 임박, **칼로리 이탈 = 목표 대비 ±10% 초과 · 오늘 진행분은 빼고 어제까지 완료된 날 평균으로 판정**), 주간 코칭 메모, 회원 처방 숙제(종목·무게·횟수·세트·메모)와 **회원 숙제 완료도(%)·중량 조절 확인**, 4자리 체크인 PIN, 폼 체크 영상 링크, **상단 고정 「현재 관리 중」 배너(회원 이름 + PT 회차·잔여·목표 kcal, OT 예약 화면 전환 시 OT 상태 표시)**, **코칭 탭과 분리된 3단계 「👤 회원 등록 · PIN 설정」 전용 관리 영역(① 새 회원 등록 → ② 회원 체크인 PIN (4자리, 필수) → ③ 체크인 링크 발행, PIN 저장 전 발행 잠금)**, **`📅 회원 일일 운동일지` 카드(회원이 만든 하루 단위 일지의 날짜·태그·종목·총 볼륨)**, 운동일지(**`🏋️ 오늘의 운동일지` 카드 — 분할·회차 없이 오늘 일지 전체를 한 목록으로, 부위·제목 태그 칩(전신·상체·하체·밀기·당기기·유산소)이 종목 프리셋을 바꾸고 새 기록은 `workouts.daily`에 저장**, **단일 처방 루틴 편집(부위 태그 · 종목 프리셋/직접 입력 · 세트·횟수·무게·메모 · 순서 바꾸기, 회원 앱에는 1회차로 전달)**, **내 루틴 프리셋(트레이너가 직접 저장·한 번에 적용·삭제, 기본 제공 프리셋 없음, `pt_presets` 동기화)**, 부위별 프리셋(하체 16·상체 20·밀기 9·당기기 11·유산소 8·전신 36), 세트별 무게·횟수·RPE·볼륨·직전 기록, 회원이 실제로 채운 세트·볼륨, **회원 자유 일일 일지(`workouts.daily`·`dailyLogs`)도 같은 볼륨·처방·추이에 반영**), 체중·걸음수·섭취 칼로리·운동량 7일 추이 그래프(칼로리 계산기 탭), 클라우드 동기화 설정 |
| `checkin.html` | 국문 회원 페이지 — 2탭(오늘 체크인 / 운동일지). 상단 **날짜 바(◀ 어제 · 날짜 선택 · 오늘)로 최근 30일 안의 지난 날짜 체크인·운동일지를 소급 입력**(그 날짜의 체중·걸음수·칼로리·컨디션·숙제 완료·운동 기록을 불러오고, 저장하면 `pt_checkins`의 `log_date`도 그 날짜), 체중·걸음수·섭취 칼로리·컨디션·🎥 폼 체크 영상 링크 입력, 오늘 숙제 요약 배너(**2/5 완료 · 누르면 운동일지 탭으로**), **자유 일일 운동일지**: 이번 주(월~일) 7일 스트립과 **`+ 오늘 일지 추가`**(선택한 날짜 기준 `+ 일지 추가`)로 운동 나온 날마다 하루 단위 일지 페이지를 만들고, **날짜(`12/18(금)`) + 원터치 태그 칩(전신·상체·하체·밀기·당기기·유산소 + 직접 입력)**을 지정하며, **`📋 선생님 루틴 불러오기`**(처방 회차 선택 → 처방 종목이 세트 빈칸으로 세팅) · 처방 카드(**완료 체크 · −5kg/−2.5kg/+2.5kg 중량 조절 · 일지에 기록**) · 세트/무게/횟수/RPE/메모·볼륨·직전 기록 비교(레거시 `two/twox2/three`·`logs` 기록도 날짜별로 그대로 표시) · **`운동일지 저장` 버튼(즉시 로컬+클라우드 동기화)** · **초안 자동 임시 저장·복원(앱을 나갔다 와도 입력 유지, 클라우드 pull이 편집 중 초안·열린 탭·포커스 입력을 덮지 않음)**, PIN 잠금 회원은 4자리 PIN 입력 후 시작 · **재등록 의사 선택에 따른 3단 리포트**(재등록 예정 = 격려 축하 카드 / 고민 중·이번 회차까지 = 성과·자립도 게이지·로드맵) · 체험 모드에는 **`👋 처음이에요 · 무료 OT/상담 예약` 설문** · **링크 없이 열면 주요 기능 3장 슬라이드와 `👋 처음이에요` 버튼만 있는 입구 카드**(대시보드는 `미리 체험해 보기`로 열고 `← 입구로`로 복귀, 3.5초 자동 넘김은 손으로 넘기면 멈춤) |
| `trainer-en.html` | 영문 트레이너 페이지 (English trainer page) |
| `checkin-en.html` | 영문 회원 체크인 페이지 (English check-in page) |
| `pt.html` | 국문 개인 PT 홍보(랜딩) 페이지 — **MCT PRO 데이터 관리형 1:1 PT 중심 구성**: ① 히어로에서 `감으로 하는 PT는 끝 · 매일 데이터로 관리하는 1:1 PT` + 핵심 기능 칩 5개(10초 체크인·팻시크릿 식단 자동 연동·7일 체중·걸음·칼로리·볼륨 추이·6컷 체형평가 기준선·회차제 운동일지·숙제 루틴) + OT 예약·앱 체험·블로그 링크, ② 바로 아래 MCT PRO 섹션(트레이너 1:1 대면 코칭 × 데이터 관리 2장 → 핵심 기능 6장 → 회원 여정 6단계 `OT 예약 → 6컷 평가 → 주간 칼로리·분할 루틴 처방 → 매일 10초 체크인·팻시크릿 → 주 1회 리밸런싱 → 진행·재등록 리포트` → CTA), ③ 이어서 코스 4단계 흐름, 체형평가 6컷·OHSA 리포트 프리뷰(A~E), 10초 체크인 UI 예시, 4개월 체성분 그래프, 사례 11건 필터, 회원 후기, **VAT 포함 가격표(START·LV.1·LV.2·LV.3)와 이달의 이벤트**, 트레이너 프로필(이력·수상·자격 10건). 라이트/다크 테마, 모든 사진은 비식별화 처리, **비대면 OT CTA 5곳 → `checkin.html?ot=1`**, 블로그·인스타·전화·메일 링크 연결 |
| `supabase-schema.sql` | Supabase SQL Editor에서 1회 실행하는 스키마 — `pt_checkins`(체크인)·`pt_clients`(회원 명부)·`pt_presets`(트레이너 루틴 프리셋)·**`pt_ot_inquiries`(로그인 전 무료 OT/상담 예약, anon INSERT 전용)**·RLS 정책·트리거·`get_member_checkin_profile()` 함수 |

## 한/영 원터치 전환

네 페이지 모두 상단 헤더 오른쪽에 **`🌐 EN` / `🌐 KR`** 버튼이 있습니다. 누르면 같은 폴더의 짝 페이지로 바로 넘어갑니다.

- `trainer.html` · `index.html`(사이트 루트 `/`) ↔ `trainer-en.html`
- `checkin.html` ↔ `checkin-en.html`
- 체크인 링크의 `?mode=checkin&cid=...&token=...` 쿼리와 `#checkin=...` 해시는 그대로 유지되므로, 회원이 링크를 연 채로 언어만 바꿔도 같은 회원·같은 체크인 화면이 이어집니다. 같은 도메인이라 로그인 세션·로컬 기록·PIN 세션도 공유됩니다.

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
2. 트레이너 Supabase(`https://mygdlijzebbyjbkthrcc.supabase.co`)는 4종 페이지에 `DEFAULT_SB`로 내장되어 있어 **별도 입력 없이 바로 동기화**됩니다. 다른 프로젝트를 쓰려면 트레이너 페이지의 **클라우드 동기화 설정**에 Project URL과 publishable(anon) 키를 입력하거나, 체크인 링크에 `?sb=` 값을 붙이면 그 값이 우선합니다.
3. **클라우드 동기화 설정**에서 값을 비우면 기본값으로 돌아가지 않고 로컬 모드로 남습니다.
4. `service_role` 비밀 키는 절대 HTML 파일이나 링크에 넣지 마세요. 이 앱은 publishable(anon) 키만 사용합니다.

## 트레이너 로그인 (처음 한 번)

1. 트레이너 페이지 상단 **🔐 트레이너 로그인** → 이메일(`power5604@gmail.com`)과 비밀번호를 입력하고 **[처음 가입]**.
2. Supabase 가 보낸 **확인 메일의 링크**를 누른 뒤 다시 **[로그인]** 합니다.
3. 로그인하면 회원 목록·목표·루틴·처방·PIN 이 `public.pt_clients` 에 저장되어 PC·폰 어디서든 같은 목록이 열립니다. 로그아웃해도 이 기기의 로컬 기록은 그대로 남습니다.
4. 회원은 로그인하지 않습니다. **체크인 링크**로만 들어오고, PIN 을 걸어 둔 회원만 4자리 PIN 을 입력합니다.

## 최근 업데이트

- **2026-12-21 · 트레이너 회원 삭제 버튼 직관화**: `trainer.html`·`trainer-en.html`·`index.html`의 회원 삭제 버튼을 `PT·매크로` 탭 안 「백업 · 삭제」 카드 아래 작은 글씨(12px, 73×38px, 스크롤해야 보임)에서 **맨 위 회원 선택 줄 바로 옆**으로 옮겼습니다. `#member-select`와 한 줄(`.member-select-row`)에 **`🗑️ 회원 삭제`**(`🗑️ Delete Member`) 버튼을 빨간 아웃라인(`--danger`, 13px bold, 44px 터치 높이)으로 배치해 회원을 고르는 즉시 옆에서 삭제할 수 있고, 첫 화면(390×844) 안에 항상 보입니다. 2단계 확인 모달(`#delete-member-modal`)은 **삭제할 회원 이름을 큰 글씨(`#delete-member-name`)로 표시**하고 확인 버튼도 **`🗑️ 이서연 회원 삭제`**처럼 회원 이름을 포함하며, 열릴 때 안전하게 `취소`에 포커스가 갑니다(배경 탭·ESC로 닫힘). 회원이 1명뿐일 때는 기존처럼 흐려지고(`is-off`) 탭하면 최소 1명 안내 토스트만 표시합니다. 「백업 · 삭제」 카드는 「백업 · 동기화」로 바꿨습니다. 로그인 전·클라우드 미설정 시 삭제는 기존처럼 로컬에만 적용되고 Supabase는 건드리지 않습니다.
- **2026-12-19 · 트레이너 페이지 2분할·3분할 탭 삭제**: `trainer.html`·`trainer-en.html`·`index.html`에서 예전 운동일지의 `2분할 / 2분할×2 / 3분할` 선택 버튼, 회차별 주간 플랜(`#t-week-plan`·`#t-week-done`), 분할 부위 탭을 삭제했습니다. 운동일지 카드는 **`🏋️ 오늘의 운동일지`**(오늘 일지 전체를 한 목록으로 표시, 부위·제목 태그 칩 6종이 종목 프리셋을 바꾸고 새 기록은 `workouts.daily`에 날짜·태그와 함께 저장, 기존 `two/twox2/three` 기록도 오늘 날짜면 그대로 조회·수정)로 바뀌었습니다. 회원 처방 루틴은 **분할·회차 선택 없이 하나의 루틴**으로 편집·저장되며(부위 태그 칩 + 종목 프리셋, 회원 앱에는 session 1로 내려가 ‘선생님 루틴 불러오기’에서 바로 채워짐), 예전 회차(1~4) 데이터는 불러올 때 session 1로 합쳐집니다. 내 루틴 프리셋도 단일 루틴(`routine['1']`)으로 저장·적용됩니다. 회원 일일 운동일지 카드(`#t-daily-card`)·날짜 클릭 필터·숙제 완료도는 그대로 유지되며, 운동량 그래프 안내 문구에서 분할 표기를 없앴습니다.
- **2026-12-18 · 제미나이 최종 점검 에지 케이스 4건 수정**: ① `checkin.html`·`checkin-en.html`의 체험 모드 `← 돌아가기`가 `location.replace('./pt.html')`로 이동해 `?demo=1` 히스토리가 남지 않아 모바일 뒤로가기 루프를 막습니다. ② 입력 중 원격 갱신이 보류(`pendingSilentRender`)되면 `#m-cloud-status`에 `새 업데이트 대기 중 · 저장/포커스 해제 시 반영`(`Update ready — applies after saving`) 안내 배지(`.pending`)를 표시하고, 저장하거나 포커스를 해제하면 보류된 갱신을 반영하며 안내를 지웁니다. ③ `trainer.html`·`trainer-en.html`·`index.html`의 `renderTrainerDaily`는 회원이 없거나 삭제 직후(`!m`)일 때 `#t-daily-week`·`#t-daily-list`·`#t-daily-filter-bar`를 비우고 `#t-daily-count`를 `최근 14일 0일`(`Last 14 days: 0`)로 초기화해 이전 회원 잔상을 제거합니다. ④ 이번 주 날짜 스트립에서 미래 날짜(`date > today`)는 `disabled`로 막아 오늘·과거 날짜만 클릭 필터로 고를 수 있고, 회원 전환 시 `renderPin(m)`이 즉시 호출돼 이전 회원 PIN·링크 상태가 남지 않는지 테스트로 고정했습니다.
- **2026-12-18 · 트레이너 일일 운동일지 날짜 클릭 필터**: `trainer.html`·`trainer-en.html`·`index.html`의 `#t-daily-card`(`📅 회원 일일 운동일지`)에서 이번 주 7일 날짜 스트립(`#t-daily-week`)을 클릭 가능한 `<button type="button" class="daily-day">`로 바꿨습니다. 날짜를 누르면 그 날짜가 초록색으로 선택(`aria-pressed`, `.selected`)되고 `#t-daily-list`에는 그날 일지의 종목·세트·볼륨만 표시됩니다. 기록이 없는 날짜를 누르면 `12/17(목)에 작성된 일지가 없어요`(영문 `No log was written on 12/17(Thu)`) 안내가 뜨고, 같은 날짜를 한 번 더 누르거나 필터 바의 `전체 보기`(`Show all`)를 누르면 최근 14일 전체 목록으로 돌아옵니다. 회원을 바꾸면 필터도 초기화됩니다.
- **2026-12-18 · 체험 모드(`?demo=1`) 뒤로가기 → 홍보 홈페이지 이동**: `checkin.html`·`checkin-en.html`의 체험 모드에서 상단 `← 돌아가기`(`← Back`) 버튼을 누르면 기기에 저장된 회원 연동 상태를 복원하거나 PIN 창을 띄우지 않고 곧바로 홍보 홈페이지(`./pt.html`)로 이동합니다. 저장된 체크인 연동 상태는 그대로 남습니다. 링크 없이 연 입구 화면의 `미리 체험해 보기` → `← 입구로` 흐름은 기존처럼 입구 카드로 돌아옵니다.
- **2026-12-18 · 트레이너 3단계 회원 등록 · PIN 필수 · 링크 발행 + 제미나이 c81d905 검수 수정**: `trainer.html`·`trainer-en.html`·`index.html`의 `#t-manage-card`를 **① 새 회원 등록 → ② 회원 체크인 PIN (4자리, 필수) → ③ 체크인 링크 발행** 3단계 카드로 정리했습니다. `#t-copy-link`·`#t-link-note`를 관리 카드 안으로 옮기고 `#v-trainer` 하단 카드는 백업·삭제만 남겼습니다. PIN이 저장되기 전에는 링크 발행 버튼이 잠금 표시(`aria-disabled`·`is-locked`)되고, 누르면 복사를 막고 **`PIN 미설정 — 4자리 PIN 설정 후 링크 발행 가능`** 안내와 함께 PIN 입력칸을 포커스·강조합니다(PIN을 비우고 저장하면 기존처럼 잠금 해제). 회원 등록·PIN 영역 입력칸은 `font-size:16px; min-height:46px; padding:12px 14px`로 키워 모바일 가독성·터치 크기를 개선했습니다. 또 ① `otCalendarPlan`이 `평일 9-12시 가능` 같은 시간 범위를 날짜(`9/12`)로 오파싱하던 버그 수정(시간 범위 제거 + `(?!\d)(?!\s*시)` 가드), ② `otLabel` 중복 토큰 dedupe, ③ `clearDraftLocal` `?demo=1` 가드, ④ `woLoadRoutine` 처방 중복 id 1클릭 중복 방지, ⑤ 같은 날짜 병합 `dailyLogs` 페이지 일괄 톰스톤 처리, ⑥ `otSubmit` `preferred_days` 80자 제한을 칩 단위로 적용해 날짜가 잘리지 않게 수정했습니다.
- **2026-12-18 · checkin 개인정보 동의 DB 제약 · `?demo=1` 격리 보강**: ① `pt_ot_inquiries`에 `privacy_consent boolean not null default false`·`privacy_consented_at timestamptz` 컬럼과 `check (privacy_consent = true)` 제약(`pt_ot_inquiries_privacy_consent_check`)을 추가하고, `anon` 컬럼 단위 INSERT 권한에 두 컬럼을 포함시켰습니다. `checkin.html`·`checkin-en.html`의 `otSubmit()` 페이로드도 `privacy_consent: true`와 `privacy_consented_at`(ISO 시각)을 보냅니다. ② `?demo=1` 체험 모드에서는 `saveCloudConfig()`가 클라우드 설정을 바꾸지 못하게 막고, URL에 `cid`(실제 회원 링크)가 있으면 `enterDemoMode()`가 데모 모드 진입을 거부합니다.
- **2026-12-18 · 회원 자유 일일 운동일지 + 트레이너 관리 영역/현재 회원 배너 + 체크인 초안 보존 + OT 복수 선택**: 회원 체크인(`checkin.html`·`checkin-en.html`)의 고정 `2분할 / 2분할×2 / 3분할`·`1~4회차` 슬롯 UI를 걷어내고 **이번 주(월~일) 7일 스트립 · `+ 오늘 일지 추가` · 날짜/태그 칩(전신·상체·하체·밀기·당기기·유산소 + 직접 입력) · `📋 선생님 루틴 불러오기`(처방 회차 선택 → 세트 빈칸) · `운동일지 저장` 버튼**의 자유 일일 일지로 개편했습니다(새 데이터는 기존 `pt_checkins.workouts` JSON 안 `daily`·`dailyLogs`에 저장, 레거시 `two/twox2/three`는 그대로 읽기 호환). 체크인 입력 중 초안은 `mct_pro_draft_v1:<회원>:<날짜>`에 자동 임시 저장되어 앱을 나갔다 와도 되살아나고, 클라우드 pull은 편집 중 초안·열린 탭·포커스된 입력을 덮지 않습니다. 트레이너(`trainer.html`·`trainer-en.html`)는 **상단 고정 「현재 관리 중」 배너**, **코칭 탭과 분리된 「👤 회원 등록 · PIN 설정」 관리 영역**, **`📅 회원 일일 운동일지` 카드**가 추가되었고 회원 일일 일지가 볼륨·처방·추이·동기화에 그대로 반영됩니다. 비대면 OT 설문은 희망 날짜(향후 7일 칩 + 직접 입력)와 시간대를 **복수 선택**할 수 있고 `preferred_days`(텍스트, ` · ` 연결)·`preferred_time`(콤마 연결)으로 저장되어 트레이너 OT 탭 표시와 구글 캘린더 파싱(첫 날짜·가장 이른 시간대)에서도 깨지지 않습니다.
- **2026-12-18 · `pt.html` MCT PRO 중심 개편**: 홍보 페이지의 첫 화면부터 `MCT PRO 데이터 관리형 1:1 PT`로 포지셔닝을 바꿨습니다. 히어로는 `감으로 하는 PT는 끝 · 매일 데이터로 관리하는 1:1 PT` + 핵심 가치 칩 5개(10초 체크인 / 팻시크릿 식단 자동 연동 / 7일 체중·걸음·칼로리·볼륨 추이 / 6컷 체형평가 기준선 / 회차제 운동일지·숙제 루틴)와 `비대면 OT 예약`(`checkin.html?ot=1`)·`MCT PRO 앱 체험`(`checkin.html`)·블로그(`blog.naver.com/majorgeon`) 링크로 구성했습니다. 이어지는 **MCT PRO 섹션**은 트레이너 1:1 대면 코칭(6컷 체형평가·직접 짠 루틴)과 데이터 관리가 한 세트임을 먼저 보여 주고, 핵심 기능 6장과 회원 여정 6단계(OT 예약 → 체형 6컷 평가 → 주간 목표 칼로리·분할 루틴 처방 → 매일 10초 체크인·팻시크릿 연동 → 주 1회 수치 기반 리밸런싱 → 재등록 자립도·진행 리포트)를 담았습니다. 트레이너 이력·수상·자격 10건, VAT 포함 가격표, 비식별화 사진, 기존 링크는 그대로 두고 섹션 순서만 `히어로 → MCT PRO → 코스 4단계 → 프로그램 → 사례 → 후기 → 가격 → 프로필 → 상담`으로 재배치했습니다.

- **2026-12-17 · 개인 PT 홍보 페이지 `pt.html` 추가**: `https://power5604-commits.github.io/mct-pro/pt.html` 에 1:1 PT 홍보(랜딩) 페이지를 올렸습니다. 페이지 크기는 단일 HTML(이미지 base64 내장)이고, **비대면 OT CTA 4곳이 모두 `checkin.html?ot=1` 로 바로 연결**되어 방문자가 입구 화면의 `👋 처음이에요` 설문으로 바로 들어갑니다. 네이버 블로그(`blog.naver.com/majorgeon`)·인스타그램·전화(`010-2039-1928`)·메일(`power5604@naver.com`) 링크를 실제 주소로 채우고, 개발용 자리표시 문구(링크 설정 안내 모달·카카오톡 자리표시·배포 안내 문구)를 모두 걷어냈습니다. 테마는 라이트(#ffffff·#16a34a)/다크(#101310·#22c55e) 두 가지이며 선택이 저장되고, 휴대폰에서는 헤더 대신 메뉴 안에서 전환합니다. 사례 건수 표기(11건)·4단계 흐름 표기를 실제 내용과 맞췄습니다.

- **2026-12-17 · 보안·버그 패치(제미나이 교차검토 반영)**: ① `pt_ot_inquiries` RLS 를 좁혔습니다 — `anon` 은 컬럼 단위 INSERT(이름·전화·설문 11칸)만 가능해 `status`·`converted_client_id`·`created_at`·`updated_at` 을 직접 넣을 수 없고, INSERT 정책도 `status = 'new'`·이름 1~40자·전화 숫자 7~15자리만 통과시킵니다. 조회·수정·삭제는 `power5604@gmail.com` 계정으로 제한하고, 이름·전화·메모 500자와 키 100~250·체중 25~300 CHECK 제약을 추가했습니다. ② `get_member_checkin_profile()` 이 `calc`(성별·나이·키·체중) 대신 `nextGoal` 한 줄만 돌려줍니다(PIN 없는 링크 개인정보 최소화, 예전 `calc` 응답도 계속 호환). ③ 구글 캘린더 날짜 — 12월에 적은 `1/5` 는 **내년 1/5** 로 넘기고 `2/31` 같은 없는 날짜는 내일로 대체하며, 날짜를 못 읽으면 버튼 아래 **`날짜 미인식 · 내일 임시 지정`** 을 표시합니다. ④ 저장 실패 시 화면을 덮어쓰지 않고 알림만 띄우며, **`✅ 정식 회원으로 전환`** 은 신청 행 저장이 성공한 뒤에만 회원을 만들고(실패 시 회원 미생성) 이미 전환했던 신청의 회원이 삭제된 경우 앱 안 확인 모달을 거칩니다. ⑤ 영문 체크인 페이지는 해외 번호 **7~15자리**를 받고, 자립도 게이지에 **`최근 N일 기준` / `기록된 M일 중`** 분모를 표시합니다.
- **2026-12-17 · 처음 방문 입구 화면 정리**: 체크인 링크(`?cid=`) 없이 열면 체크인 대시보드를 접고 **주요 기능 3장 슬라이드**(10초 데일리 체크인 / 회차별 맞춤 운동일지 / 체형 6컷 & 변화 리포트)와 **`👋 처음이에요 · 무료 OT/상담 예약`** 버튼만 남깁니다. 슬라이드는 아래 점 표시와 `‹ ›` 로 넘기고 3.5초마다 부드럽게 자동으로 넘어가며, 손으로 넘기면 자동 넘김이 멈춥니다. 대표 버튼 아래에는 "기존 회원은 트레이너가 보내드린 전용 체크인 링크로 열어주세요" 안내와 **`미리 체험해 보기`** 만 조용히 두고, 체험 화면에는 작은 **`← 입구로`** 버튼으로 돌아옵니다. `?ot=1` 로 열면 설문이 바로 열립니다. 트레이너가 보낸 `?cid=` 링크는 예전과 똑같이 PIN → 체크인으로 바로 들어갑니다(국문·영문 동일, 영문 한글 0자).
- **2026-12-17 · 재등록 선택지별 3단 리포트**: 회원 체크인 카드에서 재등록 의사를 고르면 톤이 갈립니다. **`재등록 예정`** 은 체중 변화·주간 운동량 성장·체크인/운동 기록 수를 담은 **격려 축하 카드**와 트레이너가 적은 **다음 회차 목표 1줄**, 데이터 연속성 안내가 나옵니다. **`고민 중` · `이번 회차까지`** 는 **① 내 변화(성과) ② 혼자 운동 자립도(개인운동 이행률·목표 칼로리 ±10% 유지율 게이지 2줄, 70% 미만은 주황 경고와 한 줄 진단) ③ 1단계 → 2단계 로드맵**의 3단 리포트가 나옵니다. 트레이너 페이지의 새 카드 **`다음 회차 목표 1줄`** 은 `pt_clients.calc.nextGoal` 로 저장되고, `get_member_checkin_profile()` 은 **`calc` 전체가 아니라 `nextGoal` 한 줄만** 내려 회원 화면에 표시합니다(성별·나이·키·체중은 PIN 없는 링크로 내려가지 않습니다).
- **2026-12-17 · 로그인 전 무료 OT 예약 설문 + 트레이너 OT 탭**: 링크 없이 연 체크인 페이지(체험 모드)에 **`👋 처음이에요 · 무료 OT/상담 예약`** 버튼이 생겼습니다. 이름·전화번호(필수)와 성별·키·체중·운동 경험·목적·희망 날짜/시간대·고민 메모를 받아 `pt_ot_inquiries` 에 **익명 INSERT**(`Prefer: return=minimal`)로 접수하고, 접수 완료 카드를 보여 줍니다. 트레이너 페이지의 회원 선택 바 아래 **`관리 회원 | 🆕 OT 예약`** 탭에서 신청자를 회원처럼 한 명씩 넘겨 보며 **📅 구글 캘린더에 추가**·**✅ 정식 회원으로 전환**(키·체중·성별로 미핀-세인트 지오 첫 매크로까지 계산)·**상담 완료/삭제** 를 할 수 있습니다. `anon` 은 **정해진 칸(이름·전화·설문 항목)만 INSERT** 하고, 조회·수정·삭제는 트레이너 계정만 가능합니다.
- **2026-12-17 · 회원 소급 입력**: 체크인 페이지 상단에 `◀ 어제 · 날짜 선택 · 오늘` 바를 추가했습니다. 최근 30일 안의 날짜를 고르면 그 날짜의 체중·걸음수·칼로리·컨디션·재등록 의사·숙제 완료·운동일지(처방 세트 빈칸)를 불러오고, 저장하면 `pt_checkins`의 `log_date`도 고른 날짜로 들어가 트레이너 7일 추이 그래프에 그 날짜로 반영됩니다. 숙제 완료 상태는 날짜별로 따로 저장되어 어제를 고쳐도 오늘 숙제가 지워지지 않습니다. 팻시크릿 불러오기도 고른 날짜로 요청합니다.
- **2026-12-17 · 칼로리 이탈 판정**: 목표 대비 `±15%` → **`±10%`** 로 조정하고, 판정에는 **어제까지 완료된 7일 평균**만 씁니다. 오늘 식사가 아직 끝나지 않은 회원이 이탈로 잘못 잡히지 않습니다(오늘 기록뿐이면 이탈 아님). 7일 칼로리 차트는 오늘까지 그대로 보여 줍니다.

## 보안 참고

- 내장된 `DEFAULT_SB` 값은 브라우저에 공개되는 publishable(anon) 키이며, 실제 접근 범위는 Supabase RLS가 제한합니다. `service_role` 키, 회원별 체크인 토큰, 회원 개인정보는 파일에 직접 적지 마세요.
- 회원 체크인 데이터는 Supabase RLS(행 수준 보안)로 회원별 토큰(`x-checkin-token`)이 일치하는 행만 조회·저장할 수 있습니다. PIN 잠금 회원은 PIN 을 푼 뒤 `x-member-pin` 헤더까지 함께 보내야 통과하고, PIN 을 5회 틀리면 5분 동안 잠깁니다. PIN 이 맞기 전에는 실명도 돌려주지 않습니다.
- 로그인한 트레이너는 액세스 토큰으로 `pt_checkins` 전체를 조회합니다. 로그인하지 않은 트레이너 화면은 체크인 기록을 불러오지 않으므로, 회원 체크인을 보려면 **🔐 트레이너 로그인**이 필요합니다.
- 링크 없이 연 체크인 페이지(체험 모드)는 클라우드 설정이 있어도 읽기·쓰기를 하지 않습니다.
- `pt_ot_inquiries`(무료 OT 신청)는 `anon` 에게 **컬럼 단위 INSERT 권한 13칸만** 주고, 행 조회·수정·삭제는 트레이너 계정(`power5604@gmail.com`)만 가능합니다. `anon` 이 `status`·`converted_client_id` 를 직접 넣으려 하면 401 로 거부됩니다. `privacy_consent = true` CHECK 제약이 있어 동의 없이(누락·false) 직접 요청해도 23514로 차단됩니다.
- `get_member_checkin_profile()` 이 돌려주는 개인정보는 링크로도 필요한 범위(회차·목표·매크로·처방·코칭 메모·다음 회차 목표 한 줄)로 제한됩니다. 성별·나이·키·체중(`calc`)은 내려가지 않습니다.

---

## English

MCT PRO is a static HTML web app for personal-training member management and self check-in, backed by a Supabase schema for check-in sync.

| File | Description |
| --- | --- |
| `index.html` | Trainer page served at the site root (same as `trainer.html`) |
| `pt.html` | Korean 1:1 PT promo (landing) page — 4-step course, posture/OHSA report preview, 10-second check-in UI sample, 11 result cases with filters, member reviews, VAT-included pricing (START·LV.1·LV.2·LV.3) with this month's event, trainer profile. Light/dark theme, anonymized photos only, **every OT CTA opens `checkin.html?ot=1`** |
| `trainer.html` / `trainer-en.html` | Trainer pages (Korean / English): 4 tabs — PT/macros (trainer sign-in with Supabase Auth, `pt_clients` sync, member status filters (calorie off-target = more than ±10% off the goal, judged on completed days only so today's partial intake is not flagged), weekly coaching note, prescribed routine, 4-digit check-in PIN, form-check video link), **sticky “Now managing” banner (member name + PT sessions/left/goal kcal; shows the OT state in the OT view)**, **dedicated “👤 Add Member · PIN Setup” management zone separate from the coaching tabs**, **Member daily logs card** (date · tag · exercises · total volume), workout log (2 / 2×2 / 3 split editing for the trainer, session-based weekly routine 1-4 with this-week completion, **per-session prescription editor (pick a session, add from the exercise preset or type your own, sets·reps·weight·memo, reorder)**, **My Routine Presets you build yourself (save current routine, one-tap apply, delete; no built-in presets, synced to `pt_presets`)**, presets by body part, per-set weight·reps·RPE·volume, last-record comparison, the sets and volume the member actually logged, and the member’s free daily logs (`workouts.daily`·`dailyLogs`) folded into volume, prescriptions and trends), homework prescriptions with member completion and weight adjustment, posture 6-cut, calorie calculator with 7-day trend charts |
| `checkin.html` / `checkin-en.html` | Member pages (Korean / English): 2 tabs — check-in (a **date bar (◀ Prev · date picker · Today) that backfills any of the last 30 days** with that day's weight, steps, calories, condition, homework ticks and workout log, saved to `pt_checkins` under that `log_date`; form-check video link, trainer coaching note, **homework summary banner that jumps to the workout tab**, optional 4-digit PIN gate) and workout log (**free daily logs**: a Mon–Sun week strip and `+ Add today's log` create one page per workout day with a date and one-tap tag chips (Full Body / Upper / Lower / Push / Pull / Cardio + custom); **Load coach’s routine** (pick a prescribed session) fills blank set rows; `Save Workout Log` button syncs at once; draft auto-save/restore and cloud-pull protection keep unsaved input, the open tab and the focused field; legacy `two/twox2/three` · `logs` records still show by date; prescription card with done check, −5/−2.5/+2.5 kg adjustment and Log to Workout) |
| `supabase-schema.sql` | One-time Supabase SQL schema (tables incl. `pt_presets` for trainer routine presets, RLS policies incl. PIN-gated check-in access, triggers) |

## One-touch KO/EN switch

Every page has a **`🌐 EN` / `🌐 KR`** button at the right of the top header. It jumps to the paired page in the same folder — `trainer.html` / `index.html` (site root) ↔ `trainer-en.html`, and `checkin.html` ↔ `checkin-en.html` — keeping the check-in link's `?mode=checkin&cid=...&token=...` query and `#checkin=...` hash, so the same member and the same check-in screen carry over. Being the same origin, the sign-in session, local records, and PIN session are shared.

Deploy on Netlify with no build command and publish directory `/`. The trainer Supabase (`https://mygdlijzebbyjbkthrcc.supabase.co`) is embedded as `DEFAULT_SB` in all four pages, so sync works with no setup; a saved config or a `?sb=` link value takes priority, and clearing the setting keeps local mode. The embedded value is a public publishable(anon) key — never commit a `service_role` key, member tokens, or personal data.
