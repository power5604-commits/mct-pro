-- ============================================================================
-- MCT PRO V1.01 보강 ③ · Step 1 (호환 전환 마이그레이션 — 초안, 라이브 미적용)
-- File: supabase/migrations/20261227_v101_pin_session.sql
--
-- IMPORTANT:
--   · 이 파일은 PR 검수용 초안입니다. 라이브 DB(mygdlijzebbyjbkthrcc)에 적용하지 마세요.
--   · 피클 검수 및 송보민 님 승인 후 수동 적용하세요.
--
-- 무중단 배포 순서 (3단계 — 어느 순간에도 회원 체크인 중단 0건):
--   ① [Step 1 · 이 파일] 호환 전환 SQL 적용:
--      - pt_member_sessions 테이블 생성 (SHA-256 해시만 저장, anon 접근 0)
--      - get_member_checkin_profile RPC 가 ok:true 일 때 session_token(12시간) 추가 발급
--      - checkin_header_allowed() 가 x-member-session 해시 검증을 우선 허용하되,
--        구버전 클라이언트를 위해 전환기 동안만 기존 x-member-pin 폴백을 병행 허용
--   ② [Step 2 · 본 PR 클라이언트 배포] checkin.html / checkin-en.html 배포:
--      - REST pt_checkins 요청에서 x-member-pin 헤더를 완전히 제거하고
--        x-member-session + x-checkin-token 만 전송 (401 시 RPC 재발급 후 1회 재시도)
--      - Step 1 SQL 덕분에 구/신 클라이언트 모두 무중단 동작
--      - (fatsecret-sync · ai-coach 는 get_member_checkin_profile RPC 인증 사용으로 무영향)
--   ③ [Step 3 · 최종 차단] supabase/migrations/20261227_v101_pin_session_finalize.sql 적용:
--      - 신 클라이언트 배포·안정화 확인 후 기존 x-member-pin 폴백을 완전히 제거해
--        REST PIN 오라클을 영구 차단
-- ============================================================================

-- 0) pgcrypto 확장 확인 (Supabase 기본 extensions 스키마 포함) ------------------
create extension if not exists pgcrypto;

-- 1) 회원 세션 테이블: 토큰 원문 저장 금지 (SHA-256 해시만 저장) -----------------
create table if not exists public.pt_member_sessions (
  token_hash text primary key,
  client_id  text not null references public.pt_clients(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

comment on table public.pt_member_sessions is
  'MCT PRO V1.01 · 회원 REST 세션 토큰 (SHA-256 해시만 저장, 12시간 만료, SECURITY DEFINER RPC 전용)';

create index if not exists pt_member_sessions_client_expires_idx
  on public.pt_member_sessions (client_id, expires_at desc);

alter table public.pt_member_sessions enable row level security;

-- anon / authenticated 직접 접근 차단 (오직 SECURITY DEFINER 함수만 접근)
revoke all on table public.pt_member_sessions from public;
revoke all on table public.pt_member_sessions from anon;
revoke all on table public.pt_member_sessions from authenticated;

-- 2) get_member_checkin_profile: 토큰+PIN(+5회 잠금) 통과 시에만 세션 토큰 발급 ---
--   · 기존 프로필 응답 키와 동작은 100% 그대로 유지하고 session_token 만 추가한다.
--   · 실패(토큰 불일치/삭제 회원/PIN 필요/PIN 불일치/잠금) 시 세션을 절대 발급하지 않는다.
create or replace function public.get_member_checkin_profile(
  p_cid text,
  p_token text,
  p_pin text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_row public.pt_clients%rowtype;
  v_fails integer;
  v_session_token text;
  v_token_hash text;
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

  -- 만료된 세션 및 이 회원의 이전 세션을 정리한 뒤 새 32바이트 랜덤 세션 토큰 발급 (유효 12시간)
  delete from public.pt_member_sessions
  where client_id = v_row.id or expires_at <= now();

  v_session_token := encode(gen_random_bytes(32), 'hex');
  v_token_hash := encode(digest(v_session_token, 'sha256'), 'hex');

  insert into public.pt_member_sessions (token_hash, client_id, expires_at)
  values (v_token_hash, v_row.id, now() + interval '12 hours');

  return jsonb_build_object(
    'ok', true,
    'session_token', v_session_token,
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
      'memberProfile', v_row.member_profile,
      'nextGoal', coalesce(v_row.calc ->> 'nextGoal', '')
    )
  );
end;
$$;

revoke all on function public.get_member_checkin_profile(text, text, text) from public;
grant execute on function public.get_member_checkin_profile(text, text, text) to anon, authenticated;

-- 3) checkin_header_allowed (전환기 호환 버전):
--    · 우선 x-member-session 해시 검증
--    · x-member-session 이 없는 구버전 클라이언트만 임시 x-member-pin 폴백 허용
--    · 본 PR 클라이언트 배포 완료 후 20261227_v101_pin_session_finalize.sql 로 폴백 제거
create or replace function public.checkin_header_allowed(p_cid text, p_ctok text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_hdr jsonb;
  v_tok text;
  v_sess text;
  v_pin text;
  v_hash text;
  v_row public.pt_clients%rowtype;
begin
  v_hdr := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb;
  v_tok := coalesce(v_hdr ->> 'x-checkin-token', '');
  v_sess := coalesce(v_hdr ->> 'x-member-session', '');
  v_pin := coalesce(v_hdr ->> 'x-member-pin', '');

  if v_tok = '' or v_tok <> coalesce(p_ctok, '') then
    return false;
  end if;

  select * into v_row
  from public.pt_clients
  where id = p_cid
    and deleted = false
    and checkin_token = v_tok
  limit 1;

  if not found then
    return false;
  end if;

  if v_row.pin_locked_until is not null and v_row.pin_locked_until > now() then
    return false;
  end if;

  -- 신 클라이언트 경로: x-member-session 이 전달되면 해시 검증만 수행(PIN 폴백 금지)
  if v_sess <> '' then
    if length(v_sess) <> 64 then
      return false;
    end if;
    v_hash := encode(digest(v_sess, 'sha256'), 'hex');
    return exists (
      select 1
      from public.pt_member_sessions s
      where s.token_hash = v_hash
        and s.client_id = p_cid
        and s.expires_at > now()
    );
  end if;

  -- 임시 전환기 폴백(구버전 클라이언트 전용): Step 3 finalize 마이그레이션에서 제거
  if coalesce(v_row.pin, '') <> '' and v_pin <> v_row.pin then
    return false;
  end if;

  return true;
end;
$$;

revoke all on function public.checkin_header_allowed(text, text) from public;
grant execute on function public.checkin_header_allowed(text, text) to anon, authenticated;
