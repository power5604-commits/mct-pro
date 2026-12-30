// ============================================================================
// MCT PRO V1.01 · member-report Edge Function (초안 — 배포 전 검수용)
// ----------------------------------------------------------------------------
// 역할:
//   · 회원 체크인 링크(client_id + checkin_token + pin)를 비회전 인증 전용 RPC
//     `verify_member_checkin_auth(p_cid, p_token, p_pin)` 으로 검증해 브라우저 세션을
//     회전·무효화하지 않는다.
//   · 인증 통과(ok:true) 시에만 public.pt_reports 의 최신 published=true 리포트
//     1건의 화이트리스트 payload 와 비공개 버킷 `pt-reports` 사진의 2분(120초)
//     서명 URL 을 발급해 반환한다.
//   · `get_member_checkin_profile` RPC 자체의 응답 형식은 건드리지 않는다.
//
// 보안 원칙:
//   · verify_jwt = false (함수 내부에서 apikey + 토큰 + PIN 검증)
//   · 오라클 방지: 토큰 불일치 / 삭제 회원 / PIN 필요 / PIN 불일치 / 잠금 /
//     미게시 / 리포트 없음은 모두 동일한 HTTP 401 + 동일 메시지로 응답한다.
//   · 회원당 분당 10회 요청 제한 (인메모리 슬라이딩 윈도우 — ai-coach 동일 패턴;
//     다중 Edge isolate·콜드 스타트 간 전역 강제가 필요하면 후속 DB/KV 카운터로 전환).
//   · SUPABASE_SERVICE_ROLE_KEY 는 서버 Secret 에서만 읽고 클라이언트·로그·응답에
//     절대 노출하지 않는다.
//   · 응답 payload 는 화이트리스트 키만 통과시켜 내부 메모·연락처·PIN·토큰·
//     생리 플래그·식단 원문·calc 신체정보를 원천 차단한다.
// ============================================================================

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-checkin-token, x-member-pin",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIGNED_URL_EXPIRES_SEC = 120; // 2분 만료
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_PER_MIN = 10;
const RATE_MAX_KEYS = 2000;
const MAX_BODY_BYTES = 16 * 1024;
const FETCH_TIMEOUT_MS = 8_000;

// 모든 인증 실패·미게시·리포트 없음에 대해 동일한 응답 (오라클 금지)
const UNIFIED_DENY_BODY = { ok: false, error: "unauthorized" };

const ALLOWED_PAYLOAD_KEYS = new Set([
  "version",
  "mode",
  "memberName",
  "ptTotal",
  "ptUsed",
  "startDate",
  "endDate",
  "totalDays",
  "weeks",
  "weightStart",
  "weightEnd",
  "weightDelta",
  "weightSeries",
  "volumeGrowthPct",
  "volumeFirstAvg",
  "volumeLastAvg",
  "checkinDays",
  "consistencyPct",
  "prs",
  "diet",
  "routine",
  "closingMessage",
]);

const FORBIDDEN_KEYS = new Set([
  "coachNote",
  "coach_note",
  "phone",
  "pin",
  "checkinToken",
  "checkin_token",
  "client_token",
  "period",
  "meals",
  "memo",
  "calc",
  "sex",
  "age",
  "height",
  "activity",
  "memberProfile",
  "member_profile",
  "email",
]);

function jsonRes(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function deny(): Response {
  return jsonRes(UNIFIED_DENY_BODY, 401);
}

// ---------------------------------------------------------------------------
// 회원당 분당 10회 요청 제한
// ---------------------------------------------------------------------------
const rateBuckets = new Map<string, number[]>();

function checkRateLimit(clientId: string, now: number = Date.now()): { allowed: true } | { allowed: false; retryAfterSec: number } {
  // 메모리 보호: 키가 너무 많으면 오래된 항목 정리
  if (rateBuckets.size > RATE_MAX_KEYS) {
    for (const [k, arr] of rateBuckets.entries()) {
      const kept = arr.filter((t) => now - t < RATE_WINDOW_MS);
      if (kept.length) rateBuckets.set(k, kept);
      else rateBuckets.delete(k);
    }
    while (rateBuckets.size > RATE_MAX_KEYS) {
      const oldest = rateBuckets.keys().next().value;
      if (oldest === undefined) break;
      rateBuckets.delete(oldest);
    }
  }
  const hits = (rateBuckets.get(clientId) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (hits.length >= RATE_MAX_PER_MIN) {
    rateBuckets.set(clientId, hits);
    const retryAfterSec = Math.max(1, Math.ceil((hits[0] + RATE_WINDOW_MS - now) / 1000));
    return { allowed: false, retryAfterSec };
  }
  hits.push(now);
  rateBuckets.set(clientId, hits);
  return { allowed: true };
}

// ---------------------------------------------------------------------------
// 화이트리스트 payload 정제 (중첩 객체에서도 금지 키 제거)
// ---------------------------------------------------------------------------
function stripForbiddenDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripForbiddenDeep);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    out[k] = stripForbiddenDeep(v);
  }
  return out;
}

function sanitizeReportPayload(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const src = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (!ALLOWED_PAYLOAD_KEYS.has(k) || FORBIDDEN_KEYS.has(k)) continue;
    out[k] = stripForbiddenDeep(v);
  }
  return out;
}

function isSafePhotoPath(path: unknown, clientId: string, reportId: string, kind: "before" | "after"): path is string {
  if (typeof path !== "string" || !path) return false;
  const expected = `${clientId}/${reportId}/${kind}.jpg`;
  return path === expected;
}

// ---------------------------------------------------------------------------
// 본문 파싱
// ---------------------------------------------------------------------------
async function readJsonObject(req: Request): Promise<Record<string, any> | null> {
  const len = Number(req.headers.get("content-length") || "0");
  if (isFinite(len) && len > MAX_BODY_BYTES) return null;
  let bytes: ArrayBuffer;
  try {
    bytes = await req.arrayBuffer();
  } catch {
    return null;
  }
  if (bytes.byteLength > MAX_BODY_BYTES) return null;
  try {
    const parsed = JSON.parse(new TextDecoder("utf-8").decode(bytes));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, any>;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 회원 인증 (비회전 인증 전용 RPC verify_member_checkin_auth 사용)
// ---------------------------------------------------------------------------
async function verifyMemberAuth(
  supabaseUrl: string,
  anonKey: string,
  clientId: string,
  token: string,
  pin: string,
): Promise<boolean> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "apikey": anonKey,
  };
  if (/^eyJ/i.test(anonKey)) headers["Authorization"] = `Bearer ${anonKey}`;

  let res: Response;
  try {
    res = await fetch(`${supabaseUrl}/rest/v1/rpc/verify_member_checkin_auth`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        p_cid: clientId,
        p_token: token,
        p_pin: pin || null,
      }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    return false;
  }
  if (!res.ok) return false;
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    return false;
  }
  return !!(data && data.ok === true);
}

// ---------------------------------------------------------------------------
// 비공개 버킷 120초 서명 URL 발급
// ---------------------------------------------------------------------------
async function signStoragePath(
  supabaseUrl: string,
  serviceRoleKey: string,
  path: string,
): Promise<string | null> {
  let res: Response;
  try {
    res = await fetch(`${supabaseUrl}/storage/v1/object/sign/pt-reports/${encodeURI(path)}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": serviceRoleKey,
        "Authorization": `Bearer ${serviceRoleKey}`,
      },
      body: JSON.stringify({ expiresIn: SIGNED_URL_EXPIRES_SEC }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    return null;
  }
  const rel = typeof data?.signedURL === "string"
    ? data.signedURL
    : (typeof data?.signedUrl === "string" ? data.signedUrl : "");
  if (!rel) return null;
  if (/^https?:\/\//i.test(rel)) return rel;
  const suffix = rel.startsWith("/") ? rel : `/${rel}`;
  return `${supabaseUrl}/storage/v1${suffix}`;
}

// ---------------------------------------------------------------------------
// 최신 published=true 리포트 조회
// ---------------------------------------------------------------------------
async function fetchLatestPublishedReport(
  supabaseUrl: string,
  serviceRoleKey: string,
  clientId: string,
): Promise<Record<string, any> | null> {
  const qs =
    `client_id=eq.${encodeURIComponent(clientId)}` +
    `&published=eq.true` +
    `&select=id,client_id,mode,payload,photo_before_path,photo_after_path,published,created_at,updated_at` +
    `&order=created_at.desc&limit=1`;
  let res: Response;
  try {
    res = await fetch(`${supabaseUrl}/rest/v1/pt_reports?${qs}`, {
      method: "GET",
      headers: {
        "apikey": serviceRoleKey,
        "Authorization": `Bearer ${serviceRoleKey}`,
        "Accept": "application/json",
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  let rows: any = null;
  try {
    rows = await res.json();
  } catch {
    return null;
  }
  if (!Array.isArray(rows) || !rows.length) return null;
  return rows[0] as Record<string, any>;
}

// ---------------------------------------------------------------------------
// Handler (단위 테스트에서 재사용 가능하도록 export)
// ---------------------------------------------------------------------------
export async function handleMemberReportRequest(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }
  if (req.method !== "POST") {
    return jsonRes({ ok: false, error: "method_not_allowed" }, 405);
  }

  const supabaseUrl = (Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, "");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return jsonRes({ ok: false, error: "server_unavailable" }, 503);
  }

  // apikey 필수 검사
  const apiKeyHeader = String(req.headers.get("apikey") || "").trim();
  if (!apiKeyHeader || apiKeyHeader !== anonKey) {
    return deny();
  }

  const body = await readJsonObject(req);
  if (!body) return deny();

  const clientId = typeof body.client_id === "string" ? body.client_id.trim() : "";
  const token = String(body.checkin_token || req.headers.get("x-checkin-token") || "").trim();
  const pin = String(body.pin !== undefined && body.pin !== null ? body.pin : (req.headers.get("x-member-pin") || "")).trim().slice(0, 32);

  if (!UUID_RE.test(clientId) || !token || token.length > 256) {
    return deny();
  }

  // 회원당 분당 10회 제한 (DB/RPC 조회 전 보호)
  const limit = checkRateLimit(clientId);
  if (!limit.allowed) {
    return jsonRes({ ok: false, error: "too_many_requests" }, 429, {
      "Retry-After": String(limit.retryAfterSec),
    });
  }

  const ok = await verifyMemberAuth(supabaseUrl, anonKey, clientId, token, pin);
  if (!ok) return deny();

  const row = await fetchLatestPublishedReport(supabaseUrl, serviceRoleKey, clientId);
  if (!row || !row.id || row.published !== true) return deny();

  const reportId = String(row.id);
  if (!UUID_RE.test(reportId)) return deny();

  const mode = row.mode === "graduation" ? "graduation" : "renewal";
  const safePayload = sanitizeReportPayload(row.payload);

  let photoBeforeUrl: string | null = null;
  let photoAfterUrl: string | null = null;
  if (isSafePhotoPath(row.photo_before_path, clientId, reportId, "before")) {
    photoBeforeUrl = await signStoragePath(supabaseUrl, serviceRoleKey, row.photo_before_path);
  }
  if (isSafePhotoPath(row.photo_after_path, clientId, reportId, "after")) {
    photoAfterUrl = await signStoragePath(supabaseUrl, serviceRoleKey, row.photo_after_path);
  }

  return jsonRes({
    ok: true,
    report: {
      id: reportId,
      mode,
      payload: safePayload,
      published: true,
      created_at: row.created_at || null,
      updated_at: row.updated_at || null,
      photoBeforeUrl,
      photoAfterUrl,
      expiresIn: SIGNED_URL_EXPIRES_SEC,
    },
  }, 200);
}

// Deno 런타임 진입점 (Node 테스트 환경에서 import 시 안전하게 건너뜀)
if (typeof (globalThis as any).Deno !== "undefined" && typeof (globalThis as any).Deno.serve === "function") {
  (globalThis as any).Deno.serve(handleMemberReportRequest);
}
