-- ============================================================================
-- MCT PRO V1.01 보강 ③ · Step 3 (최종 차단 마이그레이션 — 초안, 라이브 미적용)
-- File: supabase/migrations/20261227_v101_pin_session_finalize.sql
--
-- IMPORTANT:
--   · 반드시 ① 20261227_v101_pin_session.sql 적용 → ② 본 PR 클라이언트(checkin.html /
--     checkin-en.html) 배포·안정화 확인이 끝난 뒤에만 적용하세요.
--   · 적용 즉시 x-member-pin 폴백이 제거되고 x-member-session SHA-256 해시 검증만
--     허용되어 REST PIN 오라클이 영구 차단됩니다.
-- ============================================================================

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
  v_hash text;
  v_row public.pt_clients%rowtype;
begin
  v_hdr := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb;
  v_tok := coalesce(v_hdr ->> 'x-checkin-token', '');
  v_sess := coalesce(v_hdr ->> 'x-member-session', '');

  if v_tok = '' or v_tok <> coalesce(p_ctok, '') then
    return false;
  end if;

  -- x-member-pin 헤더만으로는 절대 통과하지 못한다 (오라클 영구 차단)
  if v_sess = '' or length(v_sess) <> 64 then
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

  v_hash := encode(digest(v_sess, 'sha256'), 'hex');

  return exists (
    select 1
    from public.pt_member_sessions s
    where s.token_hash = v_hash
      and s.client_id = p_cid
      and s.expires_at > now()
  );
end;
$$;

revoke all on function public.checkin_header_allowed(text, text) from public;
grant execute on function public.checkin_header_allowed(text, text) to anon, authenticated;
