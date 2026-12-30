-- ============================================================================
-- MCT PRO V1.01 긴급 보강 · 세션 토큰 회전 분리 (초안 — 라이브 미적용)
-- File: supabase/migrations/20261230_v101_session_no_rotate.sql
--
-- IMPORTANT:
--   · 이 파일은 PR 검수용 초안입니다. 라이브 DB(mygdlijzebbyjbkthrcc)에 적용하지 마세요.
--   · 검수 및 운영자 승인 후 수동 적용하세요.
--   · 기존 마이그레이션(20261227_v101_pin_session.sql,
--     20261227_v101_pin_session_finalize.sql) 및 checkin_header_allowed() 는
--     전혀 건드리지 않습니다 (Step 3 finalize 와 완전히 독립).
--
-- 배경 (V1.01 세션 토큰 충돌 · 운동일지 덮어쓰기 긴급 수정 이슈 #18):
--   · 기존 get_member_checkin_profile RPC 가 호출될 때마다 해당 회원의 세션을
--     delete ... where client_id = v_row.id 로 일괄 삭제하고 새 토큰을 발급했다.
--   · Edge Function 3곳(fatsecret-sync, ai-coach, member-report)도 인증에 같은 RPC 를
--     호출하고 발급 토큰을 버려, 브라우저가 들고 있던 x-member-session 이 즉시 무효화되고
--     pt_checkins GET 이 HTTP 200 + [] 를 반환했다.
--
-- 수동 배포 순서 (SQL 선적용 → Edge 재배포 → 클라이언트 배포):
--   1) [이 파일] SQL 적용:
--      - get_member_checkin_profile(text, text, text): 시그니처·응답 형식(ok, session_token,
--        profile)·PIN 검증·실패 카운트·5회 잠금 동작은 그대로 두고, 만료 세션만 정리
--        (where expires_at <= now())하여 다중 세션 동시 유효를 허용
--      - verify_member_checkin_auth(text, text, text): Edge Function 전용 비회전 인증 RPC
--        추가 (pt_member_sessions 를 읽지도 쓰지도 삭제하지도 않음)
--      -> 이 단계 적용 즉시 기존 브라우저·Edge 호출이 세션을 일괄 삭제하지 않게 됨
--   2) Edge Function 3곳 재배포:
--      - fatsecret-sync, ai-coach, member-report (verify_member_checkin_auth 호출)
--   3) 클라이언트 배포:
--      - checkin.html, checkin-en.html (200 [] 안전장치 + workouts 덮어쓰기 방지)
--   ※ Step 3 finalize(20261227_v101_pin_session_finalize.sql)는 본 파일과 독립이며,
--      별도 안정화 확인·승인 후 수동 적용한다.
-- ============================================================================

-- 1) get_member_checkin_profile: 기존 유효 세션 삭제 제거(만료 세션만 정리) ----------
--    시그니처 (text, text, text) 및 응답 JSONB(ok, session_token, profile) 100% 유지.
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

  -- 만료된 세션만 정리하고 기존 유효 세션은 유지한다 (다중 탭·기기·동시 호출 충돌 방지)
  delete from public.pt_member_sessions
  where expires_at <= now();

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

-- 2) verify_member_checkin_auth: Edge Function 전용 비회전 인증 RPC ----------------
--    · 토큰·삭제 여부·PIN 검증·실패 카운트·5회 5분 잠금만 수행한다.
--    · 세션 토큰을 발급하지 않으며 pt_member_sessions 를 전혀 건드리지 않는다.
create or replace function public.verify_member_checkin_auth(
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

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.verify_member_checkin_auth(text, text, text) from public;
grant execute on function public.verify_member_checkin_auth(text, text, text) to anon, authenticated;

-- PostgREST 스키마 캐시 갱신 (신규 verify_member_checkin_auth 즉시 노출)
notify pgrst, 'reload schema';
