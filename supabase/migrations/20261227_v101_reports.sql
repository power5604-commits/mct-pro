-- ============================================================================
-- MCT PRO V1.01 · 통합 성과 리포트 (초안 — 라이브 DB 미적용)
-- File: supabase/migrations/20261227_v101_reports.sql
--
-- IMPORTANT:
--   · 이 파일은 PR 검수용 초안입니다. 피클 검수 및 송보민 님 승인 후 수동 적용하세요.
--   · 라이브 DB(mygdlijzebbyjbkthrcc)에 자동 적용하지 마세요.
--
-- 포함 내역:
--   1. public.pt_reports 테이블 + 인덱스 + updated_at 트리거
--   2. 회원 1명당 공개(published=true) 리포트 최신 1건 제약 (partial unique index)
--   3. RLS 활성화 · 트레이너 계정(power5604@gmail.com) 전용 정책 · anon 권한/정책 0
--   4. 비공개 Storage 버킷 pt-reports(public=false) + 트레이너 전용 객체 정책
--      (회원은 member-report Edge Function을 통해 본인 인증 후 2분 서명 URL로만 열람)
-- ============================================================================

-- 1) 테이블: public.pt_reports ------------------------------------------------
create table if not exists public.pt_reports (
  id uuid primary key default gen_random_uuid(),
  client_id text not null references public.pt_clients(id) on delete cascade,
  mode text not null check (mode in ('renewal', 'graduation')),
  payload jsonb not null,
  photo_before_path text,
  photo_after_path text,
  published boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pt_reports_payload_is_object check (jsonb_typeof(payload) = 'object'),
  constraint pt_reports_before_path_safe check (
    photo_before_path is null
    or photo_before_path ~ '^[A-Za-z0-9_-]+/[0-9a-fA-F-]{36}/before\.jpg$'
  ),
  constraint pt_reports_after_path_safe check (
    photo_after_path is null
    or photo_after_path ~ '^[A-Za-z0-9_-]+/[0-9a-fA-F-]{36}/after\.jpg$'
  )
);

comment on table public.pt_reports is
  'MCT PRO V1.01 · 통합 성과 리포트 (재등록 제안/졸업 응원, 화이트리스트 요약 payload만 저장)';
comment on column public.pt_reports.mode is
  'renewal(재등록 제안) | graduation(졸업 응원)';
comment on column public.pt_reports.payload is
  '허용 목록(화이트리스트) 기반 요약 JSONB — coachNote, phone, pin, checkinToken, period, meals, memo, calc 신체정보 제외';
comment on column public.pt_reports.photo_before_path is
  '비공개 버킷 pt-reports 내 경로: {client_id}/{report_id}/before.jpg';
comment on column public.pt_reports.photo_after_path is
  '비공개 버킷 pt-reports 내 경로: {client_id}/{report_id}/after.jpg';

-- 2) 인덱스 & 단일 공개 제약 ---------------------------------------------------
create index if not exists pt_reports_client_created_idx
  on public.pt_reports (client_id, created_at desc);

-- 회원 1명당 published=true 리포트는 최대 1건만 허용 (새 게시 시 기존 행은 먼저 published=false)
create unique index if not exists pt_reports_one_published_per_client
  on public.pt_reports (client_id)
  where published = true;

-- 3) updated_at 자동 갱신 트리거 ----------------------------------------------
create or replace function public.touch_pt_reports_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_pt_reports_touch on public.pt_reports;
create trigger trg_pt_reports_touch
  before update on public.pt_reports
  for each row execute function public.touch_pt_reports_updated_at();

-- 4) RLS & 권한 (트레이너 전용 · anon 정책/권한 0) -----------------------------
alter table public.pt_reports enable row level security;

drop policy if exists "pt_reports_trainer_all" on public.pt_reports;
create policy "pt_reports_trainer_all"
  on public.pt_reports
  for all
  to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'power5604@gmail.com')
  with check (lower(coalesce(auth.jwt() ->> 'email', '')) = 'power5604@gmail.com');

-- anon 은 직접 SELECT/INSERT/UPDATE/DELETE 불가 (member-report Edge Function + service_role 로만 본인 인증 후 조회)
revoke all on table public.pt_reports from public;
revoke all on table public.pt_reports from anon;
grant select, insert, update, delete on table public.pt_reports to authenticated;

-- 5) 원자적 게시 RPC (이전 공개 리포트 내림 + 새 리포트 게시를 단일 트랜잭션으로 처리)
create or replace function public.publish_pt_report(
  p_id uuid,
  p_client_id text,
  p_mode text,
  p_payload jsonb,
  p_before_path text default null,
  p_after_path text default null
)
returns public.pt_reports
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.pt_reports%rowtype;
begin
  if lower(coalesce(auth.jwt() ->> 'email', '')) <> 'power5604@gmail.com' then
    raise exception 'unauthorized' using errcode = '42501';
  end if;

  update public.pt_reports
     set published = false
   where client_id = p_client_id
     and published = true;

  insert into public.pt_reports (
    id, client_id, mode, payload, photo_before_path, photo_after_path, published
  )
  values (
    p_id, p_client_id, p_mode, p_payload, p_before_path, p_after_path, true
  )
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.publish_pt_report(uuid, text, text, jsonb, text, text) from public;
revoke all on function public.publish_pt_report(uuid, text, text, jsonb, text, text) from anon;
grant execute on function public.publish_pt_report(uuid, text, text, jsonb, text, text) to authenticated;

-- 6) Storage 버킷 초안: 비공개 pt-reports --------------------------------------
-- public = false 필수 (영구/공개 URL 금지, 120초 서명 URL만 발급)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'pt-reports',
  'pt-reports',
  false,
  524288,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
  set public = false,
      file_size_limit = 524288,
      allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

-- Storage 객체 정책: 로그인한 트레이너 계정만 insert/select/update/delete, anon 정책 0
drop policy if exists "pt_reports_storage_trainer_select" on storage.objects;
create policy "pt_reports_storage_trainer_select"
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'pt-reports'
    and lower(coalesce(auth.jwt() ->> 'email', '')) = 'power5604@gmail.com'
  );

drop policy if exists "pt_reports_storage_trainer_insert" on storage.objects;
create policy "pt_reports_storage_trainer_insert"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'pt-reports'
    and lower(coalesce(auth.jwt() ->> 'email', '')) = 'power5604@gmail.com'
  );

drop policy if exists "pt_reports_storage_trainer_update" on storage.objects;
create policy "pt_reports_storage_trainer_update"
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id = 'pt-reports'
    and lower(coalesce(auth.jwt() ->> 'email', '')) = 'power5604@gmail.com'
  )
  with check (
    bucket_id = 'pt-reports'
    and lower(coalesce(auth.jwt() ->> 'email', '')) = 'power5604@gmail.com'
  );

drop policy if exists "pt_reports_storage_trainer_delete" on storage.objects;
create policy "pt_reports_storage_trainer_delete"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'pt-reports'
    and lower(coalesce(auth.jwt() ->> 'email', '')) = 'power5604@gmail.com'
  );
