-- ============================================================================
-- MCT PRO · Supabase 실시간 체크인 동기화 스키마 (1회 실행 · 최종 통합본)
-- ----------------------------------------------------------------------------
-- 사용법
--   1) Supabase 대시보드 → 프로젝트 선택 → 왼쪽 SQL Editor → New query
--   2) 이 파일 전체를 붙여넣고 RUN (Ctrl/Cmd + Enter)
--   3) Project Settings → API 에서 Project URL 과 anon public key 를 복사해
--      mct-pro-supabase-final.html → [클라우드 동기화 설정] 에 입력
-- ----------------------------------------------------------------------------
-- 하는 일
--   · public.pt_checkins 테이블 생성 (회원 1명 × 날짜 1건 = 1행, 날짜 기준 UPSERT)
--   · (client_id, log_date) UNIQUE 제약 → PostgREST upsert on_conflict 기준
--   · client_id 는 예측 가능한 순번(client_1 …) 대신 UUID 기반 고유 ID 사용
--   · client_token 컬럼 추가 → 요청 헤더 x-checkin-token 값과 행의 client_token 을 대조
--   · renewal_intent 컬럼 추가 → 회원이 고른 재등록 의사 (will_renew | considering | until_this)
--   · updated_at 자동 갱신 트리거
--   · RLS 활성화: anon 은 자기 토큰(+PIN 잠금 시 PIN)이 맞는 행만 select / insert / update,
--     로그인한 트레이너는 pt_checkins_trainer_all 정책으로 전체 조회·수정
--   · anon 삭제 권한은 주지 않음 (웹앱에서 실수로 전부 지워지는 사고 방지)
-- ----------------------------------------------------------------------------
-- 보안 요약 (꼭 읽어주세요)
--   · 체크인 링크(?mode=checkin&cid=<회원ID>&ct=<client_token>&sb=...)에는
--     회원별 비밀 토큰 ct 와 anon key 가 담겨 회원 브라우저 localStorage 에 저장됩니다.
--     앱은 모든 pt_checkins 요청에 헤더  x-checkin-token: <토큰>  을 붙입니다.
--       - 회원 화면 : 그 회원의 토큰 1개
--       - 트레이너 화면(로그인 전) : 로컬에 보관된 회원 토큰들을 쉼표(,)로 나열
--   · 회원에게 4자리 PIN 잠금이 걸려 있으면, PIN 을 풀어 sessionStorage 에 보관된 값을
--     헤더  x-member-pin: <4자리 PIN>  으로도 함께 보냅니다 (checkin_header_allowed 가 대조).
--   · 이 파일의 RLS 정책은 헤더 토큰(그리고 PIN)이 그 행의 주인과 일치하는 행만 허용하므로,
--     링크를 받은 회원이 client_id 필터를 풀어도 다른 회원의 체중·메모·컨디션을 볼 수 없습니다.
--   · PIN 은 5회 틀리면 5분 동안 잠깁니다(pin_fail_count / pin_locked_until).
--     실명은 PIN 이 맞기 전에는 get_member_checkin_profile 이 돌려주지 않습니다.
--   · 토큰은 추측 불가능한 UUID 기반 랜덤 값이며, 회원별로 다릅니다.
--   · 이 프로젝트(anon key + 회원 토큰)는 트레이너 1명 전용으로 운영하세요.
--   · service_role(비밀) 키는 절대 HTML/링크에 넣지 마세요. 이 앱은 anon 키만 씁니다.
--   · 저장 대상은 체중·걸음수·열량·매크로·컨디션·메모·재등록 의사(renewal_intent)·
--     여성 회원 생리 중 표시(period, 날짜별 boolean)·폼 체크 영상/사진 링크(video_url)뿐입니다.
--     체형평가 사진(IndexedDB)은 클라우드로 전송되지 않습니다.
--   · public.pt_clients(회원 명부)는 로그인한 트레이너만 읽고 씁니다. 회원은 로그인 없이
--     get_member_checkin_profile(링크 토큰 + 4자리 PIN)로 자기 프로필만 받습니다.
--     이 함수가 돌려주는 것은 회원이 직접 입력한 기초 정보(member_profile)와
--     트레이너가 적은 '다음 회차 목표' 한 줄까지이며,
--     트레이너의 칼로리 계산기 입력값(calc: 성별·나이·키·체중)은 내려주지 않습니다.
--   · 회원이 첫 체크인에서 입력한 기초 정보(성별·나이·키·현재 체중·운동 목적)는
--     save_member_profile(링크 토큰 + 4자리 PIN)으로 pt_clients.member_profile 에만 저장됩니다.
--     트레이너 페이지가 이 값을 읽어 칼로리 계산기 입력값에 자동으로 채웁니다.
--   · public.pt_ot_inquiries(무료 OT 신청)는 anon 은 정해진 칸만 INSERT,
--     조회·수정·삭제는 트레이너 계정(power5604@gmail.com)만 가능합니다.
-- ============================================================================

-- 0) 확장 (Supabase 기본 활성. 없을 때만 필요)
create extension if not exists pgcrypto;

-- 1) 체크인 테이블 -----------------------------------------------------------
create table if not exists public.pt_checkins (
  client_id    text         not null,                         -- 회원 ID (UUID 기반 고유 ID, 예: 3f2c…)
  client_token text,                                          -- 회원별 체크인 비밀 토큰 (x-checkin-token 헤더와 대조)
  client_name  text,                                          -- 회원 표시 이름 (신규 기기 자동 매칭용)
  log_date     date         not null,                         -- 기록 날짜 (회원 1명·날짜 1건)
  weight       numeric(5,1),                                  -- 공복 체중 kg
  steps        integer,                                       -- 걸음수
  kcal         numeric(7,1),                                  -- 총 섭취 열량 (라이트 모드 미입력 시 null)
  carbs        numeric(6,1),                                  -- 탄수 g (라이트 모드 미입력 시 null)
  protein      numeric(6,1),                                  -- 단백질 g (라이트 모드 미입력 시 null)
  fat          numeric(6,1),                                  -- 지방 g (라이트 모드 미입력 시 null)
  macros       jsonb,                                         -- 회원 체크인 하루 탄·단·지(g) {"carbs":number,"protein":number,"fat":number} | null (미입력 시 null)
  meals        jsonb,                                         -- 회원이 하루 동안 먹은 음식 목록 [{id,name,kcal,carbs,protein,fat,source,at}] (최대 50개 · 사진 미저장)
  condition    text,                                          -- 컨디션 (좋음/보통/피곤)
  memo         text,                                          -- 한 줄 메모
  period       boolean      not null default false,          -- 여성 회원 생리 중 표시 (날짜별 · 체중·컨디션 해석 참고용)
  renewal_intent text,                                       -- 재등록 의사 (will_renew | considering | until_this)
  source       text         not null default 'member',        -- member | trainer
  created_at   timestamptz  not null default now(),
  updated_at   timestamptz  not null default now(),
  constraint pt_checkins_client_date_key unique (client_id, log_date)
);

-- 이전 버전 스키마(토큰 컬럼 없음)를 이미 실행한 프로젝트에도 안전하게 적용
alter table public.pt_checkins add column if not exists client_token text;
alter table public.pt_checkins add column if not exists renewal_intent text;
alter table public.pt_checkins add column if not exists workouts jsonb;
alter table public.pt_checkins add column if not exists period boolean not null default false;
alter table public.pt_checkins add column if not exists macros jsonb;
alter table public.pt_checkins add column if not exists meals jsonb;

comment on table public.pt_checkins is 'MCT PRO 트레이너 웹앱 · 회원 일일 체크인 (회원 1명 × 날짜 1행, UPSERT)';
comment on column public.pt_checkins.client_token is '회원별 체크인 비밀 토큰 · 요청 헤더 x-checkin-token 값과 일치해야 RLS 통과';
comment on column public.pt_checkins.renewal_intent is '회원이 고른 재등록 의사 · will_renew(재등록 예정) | considering(고민 중) | until_this(이번 회차까지)';
comment on column public.pt_checkins.period is '여성 회원 전용 🩸 생리 중 표시 (날짜별 boolean, 기본 false · 회원 체크인에서만 켜고 끔)';
comment on column public.pt_checkins.workouts is '회원 운동일지 JSONB (daily/dailyLogs: 하루 단위 자유 일일 일지·태그·종목·세트별 무게/횟수/RPE/메모 + 레거시 two/twox2/three 분할별 기록 + homework: 오늘 숙제 완료·조절 중량 + weekDone: 이번 주 회차 완료)';
comment on column public.pt_checkins.macros is '회원이 입력한 하루 탄수화물·단백질·지방(g) JSONB — {"carbs": number, "protein": number, "fat": number} | null (미입력 시 null, AI 식단 추정 + 더하기/덮어쓰기를 포함해 회원 체크인에서만 기록)';
comment on column public.pt_checkins.meals is '회원이 하루 동안 먹은 음식 목록 JSONB — [{id, name, kcal, carbs, protein, fat, source: ai|fatsecret|manual, at}] (최대 50개, 사진 미저장)';
-- 2) 인덱스 -----------------------------------------------------------------
create index if not exists pt_checkins_client_date_idx
  on public.pt_checkins (client_id, log_date desc);

create index if not exists pt_checkins_updated_at_idx
  on public.pt_checkins (updated_at desc);

create index if not exists pt_checkins_client_token_idx
  on public.pt_checkins (client_token);

-- 3) updated_at 자동 갱신 ---------------------------------------------------
create or replace function public.touch_pt_checkins_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_pt_checkins_touch on public.pt_checkins;
create trigger trg_pt_checkins_touch
  before update on public.pt_checkins
  for each row execute function public.touch_pt_checkins_updated_at();

-- 4) RLS (행 수준 보안) — x-checkin-token 헤더 대조 정책 [권장 · 기본 적용] ----
alter table public.pt_checkins enable row level security;

-- 요청 헤더 x-checkin-token 을 토큰 배열로 변환하는 헬퍼 함수
--   · 헤더 예: x-checkin-token: 4c1f…              (회원 1명)
--   · 헤더 예: x-checkin-token: 4c1f…,9ab2…         (트레이너 전체 조회 · 회원별 토큰을 쉼표로 나열)
create or replace function public.pt_request_checkin_tokens()
returns text[]
language sql
stable
as $$
  select coalesce(
    string_to_array(
      nullif(
        btrim(coalesce(current_setting('request.headers', true)::jsonb ->> 'x-checkin-token', '')),
        ''
      ),
      ','
    ),
    array[]::text[]
  );
$$;

grant execute on function public.pt_request_checkin_tokens() to anon, authenticated;

-- 이전 버전 정책 제거 (이름 표기가 공백/밑줄 두 가지로 남아 있을 수 있어 모두 지운다)
drop policy if exists "pt_checkins anon select" on public.pt_checkins;
drop policy if exists "pt_checkins anon insert" on public.pt_checkins;
drop policy if exists "pt_checkins anon update" on public.pt_checkins;
drop policy if exists "pt_checkins token select" on public.pt_checkins;
drop policy if exists "pt_checkins token insert" on public.pt_checkins;
drop policy if exists "pt_checkins token update" on public.pt_checkins;
drop policy if exists "pt_checkins open select" on public.pt_checkins;
drop policy if exists "pt_checkins open insert" on public.pt_checkins;
drop policy if exists "pt_checkins open update" on public.pt_checkins;
drop policy if exists "pt_checkins_token_select" on public.pt_checkins;
drop policy if exists "pt_checkins_token_insert" on public.pt_checkins;
drop policy if exists "pt_checkins_token_update" on public.pt_checkins;
drop policy if exists "pt_checkins_trainer_all" on public.pt_checkins;

-- 체크인 요청 허용 판정: 헤더 x-checkin-token 이 그 행의 주인 토큰과 같고,
-- 회원에게 PIN 이 걸려 있으면 헤더 x-member-pin 까지 일치해야 한다.
--   · pt_clients 에 없거나 삭제된(deleted=true) client_id 는 통과시키지 않는다.
--     (임의의 client_id 로 INSERT/조회하는 우회 차단 · 삭제 회원의 기존 토큰도 무효)
--   · PIN 5회 실패로 잠긴 회원(pin_locked_until > now())은 PIN 이 맞더라도 막는다.
--     (REST API 로 x-member-pin 을 직접 대입해 잠금을 건너뛰는 우회 차단)
create or replace function public.checkin_header_allowed(p_cid text, p_ctok text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_hdr jsonb;
  v_tok text;
  v_pin text;
  v_row public.pt_clients%rowtype;
begin
  v_hdr := coalesce(current_setting('request.headers', true), '{}')::jsonb;
  v_tok := coalesce(v_hdr ->> 'x-checkin-token', '');
  v_pin := coalesce(v_hdr ->> 'x-member-pin', '');

  if v_tok = '' or v_tok <> coalesce(p_ctok, '') then
    return false;
  end if;

  select * into v_row from public.pt_clients where id = p_cid and deleted = false limit 1;
  if not found then
    return false;
  end if;

  if v_row.checkin_token <> v_tok then
    return false;
  end if;

  if v_row.pin_locked_until is not null and v_row.pin_locked_until > now() then
    return false;
  end if;

  if coalesce(v_row.pin, '') <> '' and v_pin <> v_row.pin then
    return false;
  end if;

  return true;
end;
$$;

revoke all on function public.checkin_header_allowed(text, text) from public;
grant execute on function public.checkin_header_allowed(text, text) to anon, authenticated;

-- select: 회원 본인 토큰(+PIN)으로만 조회
drop policy if exists "pt_checkins_token_select" on public.pt_checkins;
create policy "pt_checkins_token_select"
  on public.pt_checkins
  for select
  to anon
  using (public.checkin_header_allowed(client_id, client_token));

-- insert: 새 행의 client_id·client_token 이 실제 소유자와 맞을 때만 허용
--         (남의 client_id 를 선점해 UPSERT 를 막는 것을 방지)
drop policy if exists "pt_checkins_token_insert" on public.pt_checkins;
create policy "pt_checkins_token_insert"
  on public.pt_checkins
  for insert
  to anon
  with check (public.checkin_header_allowed(client_id, client_token));

-- update: 같은 날짜 UPSERT(POST + resolution=merge-duplicates) · 기존 행 수정
--         (헤더 토큰, client_id, client_token 을 바꾸는 요청도 같은 조건으로 다시 검사)
drop policy if exists "pt_checkins_token_update" on public.pt_checkins;
create policy "pt_checkins_token_update"
  on public.pt_checkins
  for update
  to anon
  using (
    public.checkin_header_allowed(
      client_id,
      coalesce(
        nullif((coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb) ->> 'x-checkin-token', ''),
        client_token
      )
    )
  )
  with check (public.checkin_header_allowed(client_id, client_token));

-- 트레이너: 로그인한 트레이너 계정은 모든 회원의 체크인을 읽고 쓴다
--         (트레이너 화면이 Authorization: Bearer <access_token> 으로 조회)
drop policy if exists "pt_checkins_trainer_all" on public.pt_checkins;
create policy "pt_checkins_trainer_all"
  on public.pt_checkins
  for all
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'power5604@gmail.com')
  with check (lower(coalesce(auth.jwt() ->> 'email', '')) = 'power5604@gmail.com');

-- ※ delete 정책은 만들지 않습니다 = anon 은 삭제 불가(실수로 전부 지워지는 사고 방지)

-- 5) 권한 (Supabase 기본값과 동일하지만 명시) -------------------------------
grant usage on schema public to anon, authenticated;
grant select, insert, update on public.pt_checkins to anon;
grant select, insert, update, delete on public.pt_checkins to authenticated;

-- 6) 트레이너 로그인 회원 명부 (public.pt_clients) --------------------------
--   · 트레이너가 Supabase Auth(이메일+비밀번호)로 로그인하면 회원 목록·목표·루틴·
--     처방·PIN 이 이 테이블에 저장되고, PC·폰 어디서 열어도 같은 목록이 보입니다.
--   · 회원은 로그인하지 않습니다. 회원은 체크인 링크(비밀 토큰)로 들어와
--     get_member_checkin_profile() 함수를 통해서만 자기 프로필을 받습니다.
--   · 한 행 = 회원 1명. id 는 웹앱이 만든 UUID 기반 회원 ID 입니다.
create table if not exists public.pt_clients (
  id             text         primary key,                    -- 회원 ID (웹앱 UUID)
  trainer_uid    uuid         references auth.users(id),      -- 담당 트레이너 계정 (선택)
  name           text         not null,                       -- 회원 이름
  checkin_token  text         not null,                       -- 체크인 링크 비밀 토큰
  pin            text,                                        -- 4자리 체크인 PIN (null/빈 값 = 잠금 없음)
  pt_used        integer      not null default 0,             -- 진행 회차
  pt_total       integer      not null default 20,            -- 등록 회차
  renewal_intent text         default '',                     -- 재등록 의사
  goal           text         default '',                     -- cut | maintain | bulk
  kcal           integer      not null default 0,             -- 목표 열량 (트레이너가 설정·저장하기 전까지 0)
  carb           integer      not null default 0,             -- 탄수 목표 g (미설정 0)
  pro            integer      not null default 0,             -- 단백질 목표 g (미설정 0)
  fat            integer      not null default 0,             -- 지방 목표 g (미설정 0)
  split_mode     text         not null default '3',           -- 2 | 2x2 | 3
  week_plan      jsonb,                                       -- 요일별 루틴
  prescribed     jsonb,                                       -- 처방 루틴 [{id, cat, text}]
  coach_note     text         default '',                     -- 주간 코칭 메모
  calc           jsonb,                                       -- 칼로리 계산기 입력값
  member_profile jsonb,                                       -- 회원 앱에서 입력한 기초 정보 {sex, age, height, weight, purpose, phone, done, skipped, updatedAt}
  deleted        boolean      not null default false,         -- 회원 삭제 표시 (되살아나지 않게)
  updated_at     timestamptz  not null default now()
);

comment on table public.pt_clients is 'MCT PRO 트레이너 웹앱 · 회원 명부 (회원 1명 = 1행, 트레이너 로그인 전용)';
comment on column public.pt_clients.pin is '회원별 4자리 체크인 PIN · 비어 있으면 잠금 없음';
comment on column public.pt_clients.prescribed is '트레이너가 처방한 루틴 JSONB [{id, cat, text}]';
comment on column public.pt_clients.deleted is '회원 삭제 표시 · true 인 행은 앱이 불러오지 않음';
comment on column public.pt_clients.member_profile is '회원 체크인 앱에서 입력한 기초 정보 JSONB {sex, age, height, weight, purpose, phone, done, skipped, updatedAt}';
comment on column public.pt_clients.calc is '트레이너 칼로리 계산기 입력값 (성별·나이·키·체중·활동량·nextGoal·nextContract)';

create index if not exists pt_clients_trainer_idx on public.pt_clients (trainer_uid);
create index if not exists pt_clients_updated_at_idx on public.pt_clients (updated_at desc);

-- 이전 버전에 없을 수 있는 컬럼도 안전하게 추가
alter table public.pt_clients add column if not exists pin text;
alter table public.pt_clients add column if not exists goal text default '';
alter table public.pt_clients add column if not exists week_plan jsonb;
alter table public.pt_clients add column if not exists prescribed jsonb;
alter table public.pt_clients add column if not exists coach_note text default '';
alter table public.pt_clients add column if not exists calc jsonb;
alter table public.pt_clients add column if not exists member_profile jsonb;
-- PIN 브루트포스 방지: 연속 실패 횟수와 잠금 해제 시각
alter table public.pt_clients add column if not exists pin_fail_count integer not null default 0;
alter table public.pt_clients add column if not exists pin_locked_until timestamptz;

comment on column public.pt_clients.pin_fail_count is '연속 PIN 실패 횟수 · 5회가 되면 잠금, 성공 시 0으로 되돌림';
comment on column public.pt_clients.pin_locked_until is 'PIN 5회 실패 잠금 해제 시각 · 이 시각 전에는 PIN 검증을 시도하지 않음';

-- RLS: 로그인한 트레이너(= power5604@gmail.com)만 자기 회원 명부를 읽고 쓴다
alter table public.pt_clients enable row level security;

drop policy if exists "trainer_all_pt_clients" on public.pt_clients;
create policy "trainer_all_pt_clients"
  on public.pt_clients
  for all
  to authenticated
  using (
    trainer_uid = auth.uid()
    or lower(coalesce(auth.jwt() ->> 'email', '')) = 'power5604@gmail.com'
  )
  with check (
    trainer_uid = auth.uid()
    or lower(coalesce(auth.jwt() ->> 'email', '')) = 'power5604@gmail.com'
  );

grant all on table public.pt_clients to authenticated, service_role;

-- 8) 트레이너 루틴 프리셋 (pt_presets) --------------------------------------
--   · 트레이너가 앱 안에서 직접 만들고 저장·적용·삭제하는 루틴 프리셋입니다.
--     기본 제공(하드코딩) 프리셋은 없고, 트레이너가 만든 것만 이 표에 쌓입니다.
--   · 한 행 = 프리셋 1개. routine 은 회차(1~4)별 처방 목록 JSONB 입니다.
--       {"1":[{"cat":"하체","exercise":"백스쿼트","weight":70,"reps":8,"sets":4,"text":"호흡 유지"}],
--        "2":[...], "3":[...]}
--   · 삭제는 행을 지우지 않고 deleted:true 로 남겨 다른 기기에서 되살아나지 않게 합니다.
create table if not exists public.pt_presets (
  id            text         primary key,                    -- 프리셋 ID (웹앱이 만든 ps-xxxxxxxx)
  trainer_email text         not null default '',            -- 만든 트레이너 이메일
  trainer_uid   uuid         references auth.users(id),      -- 담당 트레이너 계정 (선택)
  name          text         not null,                       -- 프리셋 이름
  split         text         not null default '3',           -- 2 | 2x2 | 3
  routine       jsonb        not null default '{}'::jsonb,   -- 회차별 처방 { "1":[{cat,exercise,weight,reps,sets,text}], ... }
  deleted       boolean      not null default false,         -- 삭제 표시 (되살아나지 않게)
  updated_at    timestamptz  not null default now()
);

comment on table public.pt_presets is 'MCT PRO 트레이너 루틴 프리셋 (트레이너가 직접 만든 처방 묶음)';
comment on column public.pt_presets.routine is '회차별 처방 JSONB {"1":[{cat,exercise,weight,reps,sets,text}], "2":[…]…}';
comment on column public.pt_presets.deleted is '프리셋 삭제 표시 · true 인 행은 앱이 목록에 보여주지 않음';

create index if not exists pt_presets_email_idx on public.pt_presets (trainer_email);
create index if not exists pt_presets_updated_at_idx on public.pt_presets (updated_at desc);

-- RLS: 로그인한 트레이너만 자기 프리셋을 읽고 쓴다 (회원 링크로는 접근 불가)
alter table public.pt_presets enable row level security;

drop policy if exists "trainer_all_pt_presets" on public.pt_presets;
create policy "trainer_all_pt_presets"
  on public.pt_presets
  for all
  to authenticated
  using (
    trainer_uid = auth.uid()
    or (trainer_email <> '' and lower(trainer_email) = lower(coalesce(auth.jwt() ->> 'email', '')))
    or lower(coalesce(auth.jwt() ->> 'email', '')) = 'power5604@gmail.com'
  )
  with check (
    trainer_uid = auth.uid()
    or (trainer_email <> '' and lower(trainer_email) = lower(coalesce(auth.jwt() ->> 'email', '')))
    or lower(coalesce(auth.jwt() ->> 'email', '')) = 'power5604@gmail.com'
  );

grant all on table public.pt_presets to authenticated, service_role;

-- 체크인 행의 폼 체크 영상/사진 링크
alter table public.pt_checkins add column if not exists video_url text;
comment on column public.pt_checkins.video_url is '회원이 붙여넣은 폼 체크 영상/사진 링크 (유튜브·드라이브 등)';

-- 7-1) OT / 상담 예약 신청 (로그인 전 '처음이에요' 설문) -------------------------
--   · 아직 회원이 아닌 사람이 체크인 페이지에서 무료 OT/상담을 신청하면 이 표에 한 줄 쌓입니다.
--   · anon 은 INSERT 만: 다른 신청자의 이름·전화번호를 절대 읽을 수 없습니다.
--     (앱은 Prefer: return=minimal 로 보내 응답 본문을 받지 않습니다.)
--   · 트레이너(authenticated = power5604@gmail.com)만 조회·수정·삭제할 수 있습니다.
create table if not exists public.pt_ot_inquiries (
  id                  text         primary key,               -- 신청 ID (웹앱 UUID)
  name                text         not null,                  -- 이름
  phone               text         not null,                  -- 전화번호
  sex                 text,                                   -- m | f
  height              numeric(5,1),                           -- 키 cm
  weight              numeric(5,1),                           -- 체중 kg
  experience          text,                                   -- beginner | novice | intermediate | advanced
  goal                text,                                   -- diet | posture | strength | other (복수 선택 시 콤마 연결: diet,posture)
  preferred_days      text,                                   -- (구) 희망 날짜/요일 텍스트 — 2026-12-22 날짜 칸 제거로 신규 신청은 null, 기존 행만 남음
  preferred_time      text,                                   -- weekday_morning | weekday_afternoon | weekday_evening | weekend_morning | weekend_afternoon (복수 선택 시 콤마 연결) · 구 morning | afternoon | evening | weekend 도 표시 호환
  memo                text,                                   -- 고민 메모
  privacy_consent     boolean      not null default false,    -- 개인정보 수집·이용 동의 (true 만 허용 · CHECK 제약)
  privacy_consented_at timestamptz,                          -- 개인정보 수집·이용 동의 시각
  status              text         not null default 'new',     -- new | contacted | converted
  converted_client_id text,                                   -- 정식 회원으로 전환된 pt_clients.id
  created_at          timestamptz  not null default now(),
  updated_at          timestamptz  not null default now()
);

comment on table public.pt_ot_inquiries is 'MCT PRO · 로그인 전 무료 OT/상담 예약 신청 (anon INSERT 전용)';
comment on column public.pt_ot_inquiries.status is 'new(신규) | contacted(상담 완료) | converted(정식 회원 전환)';
comment on column public.pt_ot_inquiries.converted_client_id is '정식 회원으로 전환했을 때 만들어진 pt_clients.id';
comment on column public.pt_ot_inquiries.privacy_consent is '개인정보 수집·이용 동의 여부 (신청 시 true 만 허용 · CHECK 제약)';
comment on column public.pt_ot_inquiries.privacy_consented_at is '개인정보 수집·이용 동의 시각';

create index if not exists pt_ot_inquiries_created_idx on public.pt_ot_inquiries (created_at desc);
create index if not exists pt_ot_inquiries_status_idx on public.pt_ot_inquiries (status);

alter table public.pt_ot_inquiries enable row level security;

-- 신청(익명): INSERT 만 허용 · 다른 신청자 정보는 조회 불가
--   · 들어올 수 있는 값은 '이름·전화가 채워진 신규 신청'뿐입니다.
--     status(전환됨)·converted_client_id(남의 회원 ID)를 미리 넣거나, 길이 제한을 넘겨
--     스팸·조작 행을 심는 길을 RLS 에서 막습니다. (컬럼 권한은 아래 grant 에서도 한 번 더 좁힙니다)
drop policy if exists "anon_insert_pt_ot_inquiries" on public.pt_ot_inquiries;
drop policy if exists "pt_ot_anon_insert" on public.pt_ot_inquiries;
create policy "anon_insert_pt_ot_inquiries"
  on public.pt_ot_inquiries
  for insert
  to anon
  with check (
    status = 'new'
    and converted_client_id is null
    and length(trim(name)) between 1 and 40
    and length(regexp_replace(phone, '[^0-9]', '', 'g')) between 7 and 15
  );

-- 트레이너(로그인): 조회·수정·삭제 — 이 프로젝트의 트레이너 계정만
--   · using(true) 로 두면 이 프로젝트에 Auth 사용자가 하나라도 생기는 순간
--     신청자 전화번호 전체가 그 계정에 열립니다. 이메일 기준으로 좁힙니다.
drop policy if exists "trainer_all_pt_ot_inquiries" on public.pt_ot_inquiries;
drop policy if exists "pt_ot_trainer_select" on public.pt_ot_inquiries;
drop policy if exists "pt_ot_trainer_update" on public.pt_ot_inquiries;
drop policy if exists "pt_ot_trainer_delete" on public.pt_ot_inquiries;
create policy "pt_ot_trainer_select"
  on public.pt_ot_inquiries
  for select
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'power5604@gmail.com');
create policy "pt_ot_trainer_update"
  on public.pt_ot_inquiries
  for update
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'power5604@gmail.com')
  with check (lower(coalesce(auth.jwt() ->> 'email', '')) = 'power5604@gmail.com');
create policy "pt_ot_trainer_delete"
  on public.pt_ot_inquiries
  for delete
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'power5604@gmail.com');

-- 컬럼 길이·범위 제한 (앱 slice 를 우회한 직접 요청도 DB 에서 막는다)
alter table public.pt_ot_inquiries drop constraint if exists pt_ot_inquiries_name_len;
alter table public.pt_ot_inquiries add constraint pt_ot_inquiries_name_len
  check (char_length(name) between 1 and 500);
alter table public.pt_ot_inquiries drop constraint if exists pt_ot_inquiries_phone_len;
alter table public.pt_ot_inquiries add constraint pt_ot_inquiries_phone_len
  check (char_length(phone) <= 500);
alter table public.pt_ot_inquiries drop constraint if exists pt_ot_inquiries_memo_len;
alter table public.pt_ot_inquiries add constraint pt_ot_inquiries_memo_len
  check (memo is null or char_length(memo) <= 500);
alter table public.pt_ot_inquiries drop constraint if exists pt_ot_inquiries_height_range;
alter table public.pt_ot_inquiries add constraint pt_ot_inquiries_height_range
  check (height is null or (height >= 100 and height <= 250));
alter table public.pt_ot_inquiries drop constraint if exists pt_ot_inquiries_weight_range;
alter table public.pt_ot_inquiries add constraint pt_ot_inquiries_weight_range
  check (weight is null or (weight >= 25 and weight <= 300));

-- 개인정보 수집·이용 동의는 DB 레벨에서도 true 만 허용한다 (프론트 체크박스를 우회한 직접 요청 차단)
alter table public.pt_ot_inquiries drop constraint if exists pt_ot_inquiries_privacy_consent_check;
alter table public.pt_ot_inquiries add constraint pt_ot_inquiries_privacy_consent_check
  check (privacy_consent = true);

-- anon 은 '신청에 필요한 칸'만 INSERT 할 수 있다.
--   · 테이블 단위 INSERT 권한을 먼저 회수해야 합니다. (안 그러면 status·converted_client_id·
--     created_at·updated_at 까지 anon 이 직접 넣을 수 있는 길이 남습니다)
--   · status 는 DB 기본값(new)으로 들어가고, 트레이너만 나중에 바꿀 수 있습니다.
revoke all on public.pt_ot_inquiries from anon;
grant insert (id, name, phone, sex, height, weight, experience, goal, preferred_days, preferred_time, memo, privacy_consent, privacy_consented_at)
  on public.pt_ot_inquiries to anon;
grant select, insert, update, delete on public.pt_ot_inquiries to authenticated, service_role;

-- 정책·권한을 바꾼 뒤 PostgREST 스키마 캐시를 새로 읽게 한다
notify pgrst, 'reload schema';

-- 7) 회원 체크인 프로필 함수 (로그인 없이 링크 토큰 + PIN 으로만) ------------
--   · 체크인 링크를 열면 웹앱이 이 함수를 호출해 최신 PT 회차·목표·매크로·루틴·
--     처방·코칭 메모를 받습니다. (링크를 다시 보내지 않아도 새로고침만으로 최신화)
--   · PIN 이 걸린 회원은 pin_required:true 만 돌려주고(실명 name 은 절대 돌려주지 않음),
--     4자리 PIN 이 맞을 때만 profile 을 돌려줍니다.
--   · PIN 을 5회 틀리면 pin_locked_until = now() + 5분 으로 잠그고 locked:true 를 돌려줍니다.
--   · 조회는 FOR UPDATE 행 잠금으로 처리해, 병렬로 들어온 PIN 시도가 같은 실패 횟수를
--     읽고 덮어써 5회 잠금을 건너뛰는 동시성 우회를 막습니다.
create or replace function public.get_member_checkin_profile(
  p_cid text,
  p_token text,
  p_pin text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.pt_clients%rowtype;
  v_fails integer;
begin
  select * into v_row
  from public.pt_clients
  where id = p_cid
    and checkin_token = p_token
    and deleted = false
  limit 1
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;

  if v_row.pin_locked_until is not null and v_row.pin_locked_until > now() then
    return jsonb_build_object('ok', false, 'pin_required', true, 'locked', true);
  end if;

  if coalesce(v_row.pin, '') <> '' then
    if coalesce(p_pin, '') = '' then
      return jsonb_build_object('ok', false, 'pin_required', true);
    end if;
    if p_pin <> v_row.pin then
      v_fails := coalesce(v_row.pin_fail_count, 0) + 1;
      update public.pt_clients
      set pin_fail_count = case when v_fails >= 5 then 0 else v_fails end,
          pin_locked_until = case when v_fails >= 5 then now() + interval '5 minutes' else null end
      where id = v_row.id;
      return jsonb_build_object('ok', false, 'pin_required', true, 'locked', v_fails >= 5);
    end if;
    if coalesce(v_row.pin_fail_count, 0) > 0 or v_row.pin_locked_until is not null then
      update public.pt_clients
      set pin_fail_count = 0, pin_locked_until = null
      where id = v_row.id;
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'profile', jsonb_build_object(
      'id', v_row.id,
      'name', v_row.name,
      'ptUsed', v_row.pt_used,
      'ptTotal', v_row.pt_total,
      'renewalIntent', coalesce(v_row.renewal_intent, ''),
      'goal', coalesce(v_row.goal, ''),
      'kcal', v_row.kcal,
      'carb', v_row.carb,
      'pro', v_row.pro,
      'fat', v_row.fat,
      'splitMode', coalesce(v_row.split_mode, '3'),
      'weekPlan', v_row.week_plan,
      'prescribed', v_row.prescribed,
      'coachNote', coalesce(v_row.coach_note, ''),
      -- 회원이 직접 입력한 기초 정보(성별·나이·키·현재 체중·운동 목적) — PIN(또는 PIN 없는 링크) 확인 뒤에만 내려준다
      'memberProfile', v_row.member_profile,
      -- 트레이너가 적은 '다음 회차 목표 1줄'만 내려준다 (calc.nextGoal)
      -- calc jsonb 를 통째로 내리면 PIN 없는 링크로도 트레이너가 입력한 성별·나이·키·체중이 노출되므로
      -- 재등록 카드가 실제로 쓰는 한 줄만 골라 보낸다
      'nextGoal', coalesce(v_row.calc ->> 'nextGoal', '')
    )
  );
end;
$$;

revoke all on function public.get_member_checkin_profile(text, text, text) from public;
grant execute on function public.get_member_checkin_profile(text, text, text) to anon, authenticated;

-- 7-1) 회원 체크인 앱 → 기초 정보 저장 (로그인 없이 링크 토큰 + PIN)
--   · 회원이 첫 체크인에서 입력한 성별·나이·키·현재 체중·운동 목적·연락처(선택)를 pt_clients.member_profile 에만 저장한다.
--   · get_member_checkin_profile 과 같은 토큰·PIN·5회 잠금 로직을 거친다(본인만 호출 가능).
--   · 트레이너가 입력한 goal·kcal·calc·처방 등 다른 칼럼은 건드리지 않고, updated_at 만 올려
--     트레이너 화면이 다음 동기화 때 이 회원의 member_profile 을 받아가게 한다.
--   · p_profile 이 {"skipped":true} 이면 '아직 입력 안 함(건너뜀)' 표시만 남기고, 이미 입력한 값은 지우지 않는다.
create or replace function public.save_member_profile(
  p_cid text,
  p_token text,
  p_pin text default null,
  p_profile jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.pt_clients%rowtype;
  v_fails integer;
  v_sex text;
  v_age_txt text;
  v_height_txt text;
  v_weight_txt text;
  v_age integer;
  v_height numeric;
  v_weight numeric;
  v_purpose text;
  v_phone text;
  v_phone_raw text;
  v_skipped boolean;
  v_done boolean;
  v_existing_done boolean;
  v_out jsonb;
begin
  select * into v_row
  from public.pt_clients
  where id = p_cid
    and checkin_token = p_token
    and deleted = false
  limit 1
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;

  if v_row.pin_locked_until is not null and v_row.pin_locked_until > now() then
    return jsonb_build_object('ok', false, 'pin_required', true, 'locked', true);
  end if;

  if coalesce(v_row.pin, '') <> '' then
    if coalesce(p_pin, '') = '' then
      return jsonb_build_object('ok', false, 'pin_required', true);
    end if;
    if p_pin <> v_row.pin then
      v_fails := coalesce(v_row.pin_fail_count, 0) + 1;
      update public.pt_clients
      set pin_fail_count = case when v_fails >= 5 then 0 else v_fails end,
          pin_locked_until = case when v_fails >= 5 then now() + interval '5 minutes' else null end
      where id = v_row.id;
      return jsonb_build_object('ok', false, 'pin_required', true, 'locked', v_fails >= 5);
    end if;
    if coalesce(v_row.pin_fail_count, 0) > 0 or v_row.pin_locked_until is not null then
      update public.pt_clients
      set pin_fail_count = 0, pin_locked_until = null
      where id = v_row.id;
    end if;
  end if;

  p_profile := coalesce(p_profile, '{}'::jsonb);
  if jsonb_typeof(p_profile) <> 'object' then
    return jsonb_build_object('ok', false, 'error', 'invalid_profile', 'field', 'profile');
  end if;
  if p_profile ? 'skipped' and jsonb_typeof(p_profile -> 'skipped') <> 'boolean' then
    return jsonb_build_object('ok', false, 'error', 'invalid_profile', 'field', 'skipped');
  end if;
  if p_profile ? 'done' and jsonb_typeof(p_profile -> 'done') <> 'boolean' then
    return jsonb_build_object('ok', false, 'error', 'invalid_profile', 'field', 'done');
  end if;
  v_skipped := case when jsonb_typeof(p_profile -> 'skipped') = 'boolean' then (p_profile ->> 'skipped')::boolean else false end;
  v_done := case when jsonb_typeof(p_profile -> 'done') = 'boolean' then (p_profile ->> 'done')::boolean else false end;
  if v_skipped and not v_done then
    v_existing_done := case when jsonb_typeof(v_row.member_profile -> 'done') = 'boolean' then (v_row.member_profile ->> 'done')::boolean else false end;
    if v_row.member_profile is null or not v_existing_done then
      v_out := jsonb_build_object(
        'skipped', true,
        'done', false,
        'updatedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      );
      update public.pt_clients
      set member_profile = v_out,
          updated_at = now()
      where id = v_row.id;
      return jsonb_build_object('ok', true, 'memberProfile', v_out);
    end if;
    return jsonb_build_object('ok', true, 'memberProfile', v_row.member_profile);
  end if;

  v_sex := lower(btrim(coalesce(p_profile ->> 'sex', '')));
  if v_sex not in ('m', 'f') then
    return jsonb_build_object('ok', false, 'error', 'invalid_profile', 'field', 'sex');
  end if;

  v_age_txt := btrim(coalesce(p_profile ->> 'age', ''));
  if v_age_txt !~ '^[0-9]{1,3}(\.[0-9]+)?$' then
    return jsonb_build_object('ok', false, 'error', 'invalid_profile', 'field', 'age');
  end if;
  v_age := round(v_age_txt::numeric)::integer;
  if v_age < 10 or v_age > 100 then
    return jsonb_build_object('ok', false, 'error', 'invalid_profile', 'field', 'age');
  end if;

  v_height_txt := btrim(coalesce(p_profile ->> 'height', ''));
  if v_height_txt !~ '^[0-9]{2,3}(\.[0-9]+)?$' then
    return jsonb_build_object('ok', false, 'error', 'invalid_profile', 'field', 'height');
  end if;
  v_height := round(v_height_txt::numeric, 1);
  if v_height < 100 or v_height > 230 then
    return jsonb_build_object('ok', false, 'error', 'invalid_profile', 'field', 'height');
  end if;

  v_weight_txt := btrim(coalesce(p_profile ->> 'weight', ''));
  if v_weight_txt !~ '^[0-9]{2,3}(\.[0-9]+)?$' then
    return jsonb_build_object('ok', false, 'error', 'invalid_profile', 'field', 'weight');
  end if;
  v_weight := round(v_weight_txt::numeric, 1);
  if v_weight < 20 or v_weight > 300 then
    return jsonb_build_object('ok', false, 'error', 'invalid_profile', 'field', 'weight');
  end if;

  v_purpose := btrim(coalesce(p_profile ->> 'purpose', ''));
  if v_purpose not in ('fat_loss', 'posture', 'strength', 'fitness') then
    return jsonb_build_object('ok', false, 'error', 'invalid_profile', 'field', 'purpose');
  end if;

  -- 연락처(선택): 비워도 되고, 입력하면 숫자 8~15자리만 허용한다. 저장은 숫자(국제번호는 + 포함)만 남긴다.
  v_phone_raw := btrim(coalesce(p_profile ->> 'phone', ''));
  v_phone := '';
  if v_phone_raw <> '' then
    if v_phone_raw !~ '^\+?[0-9()\-\s]{8,24}$' then
      return jsonb_build_object('ok', false, 'error', 'invalid_profile', 'field', 'phone');
    end if;
    v_phone := regexp_replace(v_phone_raw, '[^0-9]', '', 'g');
    if length(v_phone) < 8 or length(v_phone) > 15 then
      return jsonb_build_object('ok', false, 'error', 'invalid_profile', 'field', 'phone');
    end if;
    if left(v_phone_raw, 1) = '+' then
      v_phone := '+' || v_phone;
    end if;
  end if;

  v_out := jsonb_build_object(
    'sex', v_sex,
    'age', v_age,
    'height', v_height,
    'weight', v_weight,
    'purpose', v_purpose,
    'phone', v_phone,
    'done', true,
    'skipped', false,
    'updatedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  );

  update public.pt_clients
  set member_profile = v_out,
      updated_at = now()
  where id = v_row.id;

  return jsonb_build_object('ok', true, 'memberProfile', v_out);
end;
$$;

revoke all on function public.save_member_profile(text, text, text, jsonb) from public;
grant execute on function public.save_member_profile(text, text, text, jsonb) to anon, authenticated;

-- 8) 설치 확인 --------------------------------------------------------------
-- RUN 후 결과가 ok=true 로 나오면 준비 완료입니다.
select
  true                                      as ok,
  (select count(*) from public.pt_checkins) as checkin_rows,
  (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'pt_checkins' and column_name = 'period') as checkin_period_col,
  (select count(*) from public.pt_clients)  as client_rows,
  (select relrowsecurity from pg_class where oid = 'public.pt_checkins'::regclass) as checkin_rls,
  (select relrowsecurity from pg_class where oid = 'public.pt_clients'::regclass)  as client_rls,
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'pt_checkins') as checkin_policies,
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'pt_clients')  as client_policies,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'get_member_checkin_profile') as profile_function,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'save_member_profile') as profile_save_function,
  (select count(*) from public.pt_ot_inquiries) as ot_rows,
  (select relrowsecurity from pg_class where oid = 'public.pt_ot_inquiries'::regclass) as ot_rls,
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'pt_ot_inquiries') as ot_policies;

notify pgrst, 'reload schema';

-- ============================================================================
-- [참고] 앱이 실제로 보내는 요청 (검증/디버깅용 · 실행하지 않아도 됩니다)
-- ----------------------------------------------------------------------------
-- ① 회원 체크인 저장(UPSERT)
--    POST {SUPABASE_URL}/rest/v1/pt_checkins?on_conflict=client_id,log_date
--    headers: apikey:{ANON_KEY}
--             Authorization: Bearer {ANON_KEY}
--             Content-Type: application/json
--             Prefer: resolution=merge-duplicates,return=representation
--             x-checkin-token: {회원의 client_token}
--             x-member-pin: {PIN 잠금 회원이면 4자리 PIN}   ← PIN 잠금 회원 필수
--    body:   [{"client_id":"3f2c9a1e-…","client_token":"4c1f…","client_name":"박준혁 회원님 (34세/남)",
--              "log_date":"2026-12-16","weight":98.2,"steps":10250,
--              "kcal":2600,"carbs":300,"protein":185,"fat":70,"macros":{"carbs":300,"protein":185,"fat":70},
--              "condition":"좋음","memo":"수면 7시간","period":false,"renewal_intent":"will_renew","source":"member"}]
--    · 회원 라이트 모드(?mode=checkin)에서는 kcal·carbs·protein·fat 을 null 로 보내
--      트레이너가 입력해 둔 값을 덮어쓰지 않습니다. 회원이 입력한 주간 탄·단·지는 macros jsonb 로 보냅니다(null 가능).
--
-- ② 트레이너 화면 동기화(GET)
--    GET {SUPABASE_URL}/rest/v1/pt_checkins
--        ?select=client_id,client_name,log_date,weight,steps,kcal,carbs,protein,fat,condition,memo,renewal_intent,source,updated_at,workouts,video_url,period,macros
--        &order=log_date.desc[&client_id=eq.<회원ID>]
--        &limit=2000
--    headers: apikey
--             + 로그인한 트레이너면 Authorization: Bearer {access_token}
--             + 로그인 전이면 x-checkin-token: {회원 토큰들, 쉼표 구분}
--
-- ③ 트레이너 로그인 (Supabase Auth · 앱의 [🔐 트레이너 로그인] 버튼)
--    POST {SUPABASE_URL}/auth/v1/token?grant_type=password
--    headers: apikey:{PUBLISHABLE_KEY}
--    body:   {"email":"power5604@gmail.com","password":"********"}
--    · 처음 한 번은 POST {SUPABASE_URL}/auth/v1/signup 으로 계정을 만들고,
--      Supabase 가 보낸 확인 메일의 링크를 누른 뒤 로그인합니다.
--      (Authentication → Providers → Email 의 'Confirm email' 이 켜져 있으면 필수)
--    · 로그인하면 access_token 을 localStorage(mct_trainer_auth_v1)에 저장하고,
--      이후 pt_clients 요청은 Authorization: Bearer {access_token} 으로 나갑니다.
--
-- ④ 회원 명부 동기화 (로그인한 트레이너만)
--    POST {SUPABASE_URL}/rest/v1/pt_clients?on_conflict=id
--    headers: apikey:{PUBLISHABLE_KEY}
--             Authorization: Bearer {access_token}
--             Prefer: resolution=merge-duplicates,return=minimal
--    body:   [{"id":"3f2c9a1e-…","name":"박준혁","checkin_token":"4c1f…","pin":"1234",
--              "pt_used":14,"pt_total":20,"renewal_intent":"will_renew","goal":"cut",
--              "kcal":2000,"carb":200,"pro":140,"fat":60,"split_mode":"3",
--              "week_plan":{...},"prescribed":[{"id":"pr-…","cat":"하체","text":"백스쿼트 70kg × 8회 × 4세트"}],
--              "coach_note":"이번 주 하체 집중","calc":{...},
--              "member_profile":{"sex":"f","age":29,"height":163,"weight":54.5,"purpose":"fat_loss","phone":"01012345678","done":true,"skipped":false,"updatedAt":"2026-12-21T05:10:00.000Z"},
--              "deleted":false,"updated_at":"2026-12-21T05:10:00.000Z"}]
--    GET {SUPABASE_URL}/rest/v1/pt_clients?select=*&deleted=eq.false&order=updated_at.asc
--    · 회원 삭제는 행을 지우지 않고 deleted:true 로 upsert 합니다 (다른 기기에서 되살아나지 않게).
--
-- ⑤ 회원 체크인 프로필 (로그인 없이 링크 토큰 + PIN)
--    POST {SUPABASE_URL}/rest/v1/rpc/get_member_checkin_profile
--    headers: apikey:{PUBLISHABLE_KEY}
--    body:   {"p_cid":"3f2c9a1e-…","p_token":"4c1f…","p_pin":"1234"}
--    응답:   {"ok":true,"profile":{"ptUsed":14,"ptTotal":20,"kcal":2000,…,
--              "prescribed":[…],"coachNote":"이번 주 하체 집중","nextGoal":"주 3회 고정 + 체중 -2kg"}}
--            {"ok":false,"pin_required":true}                  ← PIN 필요(PIN 없이 호출)
--            {"ok":false,"pin_required":true}                  ← PIN 불일치 (실명은 돌려주지 않음)
--            {"ok":false,"pin_required":true,"locked":true}    ← 5회 실패로 5분 잠금
--            {"ok":false,"error":"not_found"}                  ← 링크 토큰 불일치
--
-- ⑤-b 회원 기초 정보 저장 (회원 앱 첫 체크인 · 로그인 없이 링크 토큰 + PIN)
--    POST {SUPABASE_URL}/rest/v1/rpc/save_member_profile
--    headers: apikey:{PUBLISHABLE_KEY}
--    body:   {"p_cid":"3f2c9a1e-…","p_token":"4c1f…","p_pin":"1234",
--             "p_profile":{"sex":"f","age":29,"height":163,"weight":54.5,"purpose":"fat_loss","phone":"010-1234-5678","done":true}}
--    응답:   {"ok":true,"memberProfile":{"sex":"f","age":29,"height":163,"weight":54.5,"purpose":"fat_loss","phone":"01012345678",
--                                      "done":true,"skipped":false,"updatedAt":"2026-12-21T05:10:00.000Z"}}
--    · phone 은 선택 — 빈 값 허용, 입력 시 숫자 8~15자리(서버가 숫자만 남겨 저장 · 예 010-1234-5678 → 01012345678).
--            {"ok":false,"pin_required":true}                  ← PIN 필요 / 불일치 (5회 실패 시 locked:true · 5분 잠금)
--            {"ok":false,"error":"not_found"}                  ← 링크 토큰 불일치 · 삭제된 회원
--            {"ok":false,"error":"invalid_profile","field":"age"}   ← 값 범위 오류
--    · 건너뛰기는 p_profile {"skipped":true} → member_profile 에 {"skipped":true,"done":false,updatedAt} 만 기록(이미 입력한 값은 보존).
--
-- ⑥ 루틴 프리셋 (트레이너 로그인 전용 · 앱의 '내 루틴 프리셋' 패널)
--    POST {SUPABASE_URL}/rest/v1/pt_presets?on_conflict=id
--    headers: apikey:{PUBLISHABLE_KEY}, Authorization: Bearer {트레이너 access_token}
--    body:   [{"id":"ps-1a2b3c4d","trainer_email":"power5604@gmail.com","name":"하체 A","split":"3",
--              "routine":{"1":[{"cat":"하체","exercise":"백스쿼트","weight":70,"reps":8,"sets":4,"text":""}]},
--              "deleted":false,"updated_at":"2026-12-17T10:00:00.000Z"}]
--    GET {SUPABASE_URL}/rest/v1/pt_presets?select=*&order=updated_at.asc
--
-- ⑦ OT / 상담 예약 신청 (로그인 전 익명 INSERT · 트레이너만 조회)
--    POST {SUPABASE_URL}/rest/v1/pt_ot_inquiries
--    headers: apikey:{PUBLISHABLE_KEY}
--             Content-Type: application/json
--             Prefer: return=minimal          ← anon 은 SELECT 권한이 없어 반드시 minimal
--    body:   {"id":"9b1c…","name":"박신규","phone":"010-1234-5678",
--             "sex":"f","height":165,"weight":58.5,"experience":"beginner","goal":"diet",
--             "preferred_days":"12/20(토)","preferred_time":"evening","memo":"허리가 안 좋아요"}
--    ↑ status 는 보내지 않습니다. anon 에게는 status·converted_client_id·created_at·updated_at
--      컬럼 권한이 없고, DB 기본값(new)으로 들어갑니다.
--    GET {SUPABASE_URL}/rest/v1/pt_ot_inquiries?select=*&order=created_at.desc&limit=200
--    headers: apikey:{PUBLISHABLE_KEY}, Authorization: Bearer {트레이너 access_token}
--
-- ⑧ 수동 확인용 샘플 쿼리 (SQL Editor)
--    select * from public.pt_checkins order by log_date desc limit 20;
--    select id, name, pt_used, pt_total, pin, deleted, updated_at from public.pt_clients order by updated_at desc;
--    select id, name, split, deleted, updated_at from public.pt_presets order by updated_at desc;
-- ============================================================================
--
-- [선택 · 디버깅용] 토큰 제한을 잠시 풀어 열람을 허용해야 할 때만 사용하세요 (권장하지 않음)
-- ----------------------------------------------------------------------------
-- drop policy if exists "pt_checkins_token_select" on public.pt_checkins;
-- drop policy if exists "pt_checkins_token_insert" on public.pt_checkins;
-- drop policy if exists "pt_checkins_token_update" on public.pt_checkins;
-- create policy "pt_checkins open select" on public.pt_checkins for select to anon, authenticated using (true);
-- create policy "pt_checkins open insert" on public.pt_checkins for insert to anon, authenticated with check (true);
-- create policy "pt_checkins open update" on public.pt_checkins for update to anon, authenticated using (true) with check (true);
--
-- [선택 · 되돌리기] 디버깅 후 다시 토큰 대조 정책으로 잠그려면 이 파일을 그대로 다시 RUN 하세요.
-- (drop policy if exists + create policy 라서 여러 번 실행해도 안전합니다.)
--
-- [안내] 토큰 RLS 를 적용하면 트레이너 기기는 회원 토큰을 보관한 기기에서만 전체 조회가 됩니다.
--        회원 토큰은 체크인 링크를 만들 때 로컬 회원 데이터에 저장되고,
--        HTML 이 저장하는 데이터(회원 목록)에 함께 들어가므로 백업/복원 시에도 유지됩니다.
-- ============================================================================
