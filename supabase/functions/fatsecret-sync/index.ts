import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-checkin-token, x-member-pin",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_URL_LENGTH = 2048;
const MAX_BODY_BYTES = 64 * 1024;
// FatSecret 외부 API 호출 제한 시간 (10~15초) — 지연 응답에 Edge Function 이 무기한 대기하지 않게 한다
const UPSTREAM_TIMEOUT_MS = 12000;

// return_url 허용 목록 (오픈 리다이렉트 차단)
//   · https://power5604-commits.github.io/mct-pro/...  (GitHub Pages 앱 경로만)
//   · http://localhost:<any port> · http://127.0.0.1:<any port>  (로컬 테스트)
function isAllowedReturnUrl(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  const s = raw.trim();
  if (!s || s.length > MAX_URL_LENGTH) return false;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return false;
  }
  if (u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  if (u.protocol === "https:" && host === "power5604-commits.github.io") {
    return u.pathname === "/mct-pro" || u.pathname.startsWith("/mct-pro/");
  }
  if (u.protocol === "http:" && (host === "localhost" || host === "127.0.0.1")) {
    return true;
  }
  return false;
}

// 회원 인증: 비회전 인증 전용 verify_member_checkin_auth RPC 로 검증한다 (브라우저 세션 무영향)
//   · anon key 로 호출 (RPC 는 SECURITY DEFINER, 토큰·PIN 이 맞아야만 ok:true)
//   · 삭제 회원 · 토큰 불일치 · PIN 불일치 · PIN 5회 실패 잠금을 체크인 화면과 동일하게 적용
type AuthResult =
  | { ok: true }
  | { ok: false; error: "unauthorized" | "pin_required" | "pin_locked" | "auth_unavailable" };

async function verifyMemberAuth(clientId: string, token: string, pin: string): Promise<AuthResult> {
  const supabaseUrl = (Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, "");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  if (!supabaseUrl || !anonKey) return { ok: false, error: "auth_unavailable" };

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "apikey": anonKey,
  };
  // Publishable 키(sb_publishable_…)는 JWT 가 아니라 Authorization 헤더가 필요 없다
  if (/^eyJ/i.test(anonKey)) headers["Authorization"] = "Bearer " + anonKey;

  let res: Response;
  try {
    res = await fetch(`${supabaseUrl}/rest/v1/rpc/verify_member_checkin_auth`, {
      method: "POST",
      headers,
      body: JSON.stringify({ p_cid: clientId, p_token: token, p_pin: pin || null }),
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return { ok: false, error: "auth_unavailable" };
  }
  if (!res.ok) return { ok: false, error: "auth_unavailable" };

  let data: any = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (data && data.ok === true) return { ok: true };
  if (data && data.pin_required === true) {
    return { ok: false, error: data.locked === true ? "pin_locked" : "pin_required" };
  }
  // not_found(토큰 불일치·삭제 회원)와 그 밖의 모든 실패는 같은 401 unauthorized
  return { ok: false, error: "unauthorized" };
}

// POST JSON 본문(작은 객체)만 읽는다. 본문이 없거나 깨졌으면 빈 객체 (GET 은 읽지 않음)
async function readJsonObject(req: Request): Promise<Record<string, any>> {
  if (req.method !== "POST") return {};
  try {
    const len = Number(req.headers.get("content-length") || "0");
    if (isFinite(len) && len > MAX_BODY_BYTES) return {};
    const txt = await req.text();
    if (!txt || txt.length > MAX_BODY_BYTES) return {};
    const parsed = JSON.parse(txt);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, any>;
    }
  } catch {
    // ignore malformed body
  }
  return {};
}

// 본문(문자열) → 쿼리 순으로 값 읽기
function paramStr(
  payload: Record<string, any>,
  url: URL,
  bodyKey: string,
  queryKey: string,
): string {
  const v = payload[bodyKey];
  if (typeof v === "string") return v.trim();
  return (url.searchParams.get(queryKey) || "").trim();
}

function rfc3986(str: string): string {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
}

async function hmacSha1Base64(key: string, data: string): Promise<string> {
  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(key),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(data));
  const bytes = new Uint8Array(sig);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

async function signOAuth1(
  method: string,
  baseUrl: string,
  params: Record<string, string>,
  consumerSecret: string,
  tokenSecret = "",
): Promise<Record<string, string>> {
  const oauthParams: Record<string, string> = {
    oauth_consumer_key: params.oauth_consumer_key,
    oauth_nonce: crypto.randomUUID().replace(/-/g, ""),
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: String(Math.floor(Date.now() / 1000)),
    oauth_version: "1.0",
    ...params,
  };
  const sorted = Object.keys(oauthParams)
    .sort()
    .map((k) => `${rfc3986(k)}=${rfc3986(oauthParams[k])}`)
    .join("&");
  const baseString = `${method.toUpperCase()}&${rfc3986(baseUrl)}&${rfc3986(sorted)}`;
  const signingKey = `${rfc3986(consumerSecret)}&${rfc3986(tokenSecret)}`;
  oauthParams.oauth_signature = await hmacSha1Base64(signingKey, baseString);
  return oauthParams;
}

function toEpochDays(dateStr: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) {
    const nowKst = new Date(Date.now() + 9 * 3600 * 1000);
    const y = nowKst.getUTCFullYear();
    const mo = nowKst.getUTCMonth();
    const d = nowKst.getUTCDate();
    return Math.floor(Date.UTC(y, mo, d) / 86400000);
  }
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000);
}

// 그램 값: 빠졌거나 NaN·음수면 0, 소수 1자리 반올림
function fsGram(v: unknown): number {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n;
}

// 하루 음식 목록(entries)으로 내려줄 값: 유한한 숫자만, 이름은 공백 정리 후 80자, 1일 최대 50개
const MAX_MEAL_ENTRIES = 50;
const MAX_MEAL_NAME = 80;
const MAX_ENTRY_KCAL = 5000;
const MAX_ENTRY_GRAM = 1000;

function fsEntryKcal(v: unknown): number {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(MAX_ENTRY_KCAL, Math.round(n));
}

function fsEntryName(item: Record<string, unknown>): string {
  // 빈 문자열·공백만 있는 이름은 없는 것으로 보고 다음 후보 필드로 넘어간다 (food_entry_name → food_name → name → description)
  const candidates = [
    item?.food_entry_name,
    item?.food_name,
    item?.name,
    item?.food_entry_description,
  ];
  for (const raw of candidates) {
    if (raw === null || raw === undefined) continue;
    const s = String(raw).replace(/\s+/g, " ").trim().slice(0, MAX_MEAL_NAME).trim();
    if (s) return s;
  }
  return "음식";
}

function fsEntryGram(v: unknown): number {
  return Math.round(Math.min(MAX_ENTRY_GRAM, fsGram(v)) * 10) / 10;
}

function fsMealLabel(v: unknown): string {
  return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

// 탄·단·지 에너지 비율(%), 정수 합계 100 — 최대잔여법으로 반올림해 합이 100%가 되게 한다
function macroRatio(
  carbs: number,
  protein: number,
  fat: number,
): { carbs_pct: number; protein_pct: number; fat_pct: number } | null {
  const cE = carbs * 4;
  const pE = protein * 4;
  const fE = fat * 9;
  const sumE = cE + pE + fE;
  if (!Number.isFinite(sumE) || sumE <= 0) return null;
  const raw = [(cE / sumE) * 100, (pE / sumE) * 100, (fE / sumE) * 100];
  const floors = raw.map((v) => Math.floor(v));
  let remain = 100 - (floors[0] + floors[1] + floors[2]);
  const order = [0, 1, 2].sort((a, b) => (raw[b] - floors[b]) - (raw[a] - floors[a]));
  for (let i = 0; i < order.length && remain > 0; i++, remain--) {
    floors[order[i]] += 1;
  }
  return { carbs_pct: floors[0], protein_pct: floors[1], fat_pct: floors[2] };
}

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

// 연결 완료 후 체크인 화면으로 돌려보내는 302 (return_url 은 이미 허용 목록 검사를 통과한 값만 넘긴다)
function connectedRedirect(returnUrl: string): Response {
  const dest = new URL(returnUrl);
  dest.searchParams.set("fs", "connected");
  return Response.redirect(dest.toString(), 302);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  const url = new URL(req.url);
  const action = url.searchParams.get("action") || "status";

  const consumerKey = Deno.env.get("FATSECRET_CONSUMER_KEY") || "";
  const consumerSecret = Deno.env.get("FATSECRET_CONSUMER_SECRET") || "";
  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

  if (!supabaseUrl || !serviceRoleKey) {
    return jsonRes({ ok: false, error: "missing_supabase_env" }, 500);
  }

  if (action !== "status" && action !== "start" && action !== "callback" && action !== "sync") {
    return jsonRes({ ok: false, error: "unknown_action" }, 400);
  }

  const sb = createClient(supabaseUrl, serviceRoleKey);
  const selfBase = `${supabaseUrl}/functions/v1/fatsecret-sync`;

  // -------------------------------------------------------------------------
  // callback: FatSecret OAuth1 이 브라우저를 돌려보내는 곳 (회원 헤더 없음)
  //   · start 때 저장한 request_token 과 callback 의 oauth_token 이 같아야만 진행 (토큰 교환)
  //   · 이미 연결된 회원(oauth_token 저장됨)의 재진입은 교환 없이 연결됨으로 돌려보낸다 (v10)
  //   · return_url 은 허용 목록만 통과 — 아니면 리다이렉트하지 않고 JSON OK
  // -------------------------------------------------------------------------
  if (action === "callback") {
    const clientId = (url.searchParams.get("client_id") || "").trim();
    const returnUrl = (url.searchParams.get("return_url") || "").trim();
    const oauthToken = (url.searchParams.get("oauth_token") || "").trim();
    const oauthVerifier = (url.searchParams.get("oauth_verifier") || "").trim();

    if (!clientId || !UUID_RE.test(clientId)) {
      return jsonRes({ ok: false, error: "invalid_client_id" }, 400);
    }
    if (!oauthToken || !oauthVerifier) {
      return jsonRes({ ok: false, error: "missing_oauth_callback_params" }, 400);
    }
    if (!consumerKey || !consumerSecret) {
      return jsonRes(
        { ok: false, error: "fatsecret_secrets_not_configured" },
        503,
      );
    }

    const { data: row } = await sb
      .from("pt_fatsecret_tokens")
      .select("oauth_token, request_token, request_token_secret")
      .eq("client_id", clientId)
      .maybeSingle();

    if (!row?.request_token_secret || row.request_token !== oauthToken) {
      // 이미 연결이 끝난 회원의 콜백 재진입(중복 탭 · 연결 직후 다시 시작 등) — 토큰 교환 없이
      // 연결됨으로 돌려보낸다. request_token 이 비어 있거나 다른 토큰이어도 절대 교환하지 않는다.
      //   · return_url 이 허용 목록이면 체크인 화면으로 302 (fs=connected)
      //   · 없거나 허용되지 않으면 리다이렉트 없이 JSON 만 (오픈 리다이렉트 차단 · 토큰은 응답에 싣지 않음)
      //   · 아직 연결 전(oauth_token 없음)의 불일치는 기존대로 400 invalid_request_token
      if (row?.oauth_token) {
        if (returnUrl && isAllowedReturnUrl(returnUrl)) {
          return connectedRedirect(returnUrl);
        }
        return jsonRes({ ok: true, connected: true, already_connected: true });
      }
      return jsonRes({ ok: false, error: "invalid_request_token" }, 400);
    }

    const accessUrl = "https://authentication.fatsecret.com/oauth/access_token";
    const signed = await signOAuth1(
      "GET",
      accessUrl,
      {
        oauth_consumer_key: consumerKey,
        oauth_token: oauthToken,
        oauth_verifier: oauthVerifier,
      },
      consumerSecret,
      row.request_token_secret || "",
    );

    const qs = Object.keys(signed)
      .map((k) => `${rfc3986(k)}=${rfc3986(signed[k])}`)
      .join("&");

    let resp: Response;
    let text = "";
    try {
      resp = await fetch(`${accessUrl}?${qs}`, {
        method: "GET",
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      text = await resp.text();
    } catch {
      // 지연·타임아웃·네트워크 오류는 500 이 아니라 502 JSON 으로 돌려준다
      return jsonRes({ ok: false, error: "access_token_failed" }, 502);
    }
    const parsed = new URLSearchParams(text);
    const accessToken = parsed.get("oauth_token");
    const accessSecret = parsed.get("oauth_token_secret");

    if (!resp.ok || !accessToken || !accessSecret) {
      return jsonRes(
        { ok: false, error: "access_token_failed", status: resp.status, detail: text },
        502,
      );
    }

    const { error: saveErr } = await sb.from("pt_fatsecret_tokens").upsert({
      client_id: clientId,
      oauth_token: accessToken,
      oauth_token_secret: accessSecret,
      request_token: null,
      request_token_secret: null,
      updated_at: new Date().toISOString(),
    });
    if (saveErr) {
      return jsonRes({ ok: false, error: "db_save_failed", detail: saveErr.message }, 500);
    }

    if (returnUrl && isAllowedReturnUrl(returnUrl)) {
      return connectedRedirect(returnUrl);
    }
    return jsonRes({ ok: true, connected: true });
  }

  // -------------------------------------------------------------------------
  // status · start · sync — 회원 체크인 인증 필수
  //   client_id(UUID) + x-checkin-token (+ PIN 잠금 회원이면 x-member-pin)
  //   실패는 모두 401 (unauthorized / pin_required / pin_locked), RPC 장애만 503
  // -------------------------------------------------------------------------
  const payload: Record<string, any> = action === "start" || action === "sync"
    ? await readJsonObject(req)
    : {};

  const clientId = paramStr(payload, url, "client_id", "client_id");
  if (!clientId) return jsonRes({ ok: false, error: "missing_client_id" }, 400);
  if (!UUID_RE.test(clientId)) {
    return jsonRes({ ok: false, error: "invalid_client_id" }, 400);
  }

  const tokenHeader = String(req.headers.get("x-checkin-token") || "");
  const tokenBody = typeof payload.checkin_token === "string" ? payload.checkin_token : "";
  const token = (tokenHeader || tokenBody).trim();
  if (!token || token.length > 256) {
    return jsonRes({ ok: false, error: "unauthorized" }, 401);
  }

  const rawPin = String(req.headers.get("x-member-pin") || "");
  const pin = rawPin.length > 32 ? rawPin.slice(0, 32) : rawPin;

  const auth = await verifyMemberAuth(clientId, token, pin);
  if (!auth.ok) {
    const status = auth.error === "auth_unavailable" ? 503 : 401;
    return jsonRes({ ok: false, error: auth.error }, status);
  }

  if (action === "status") {
    const { data } = await sb
      .from("pt_fatsecret_tokens")
      .select("oauth_token, updated_at")
      .eq("client_id", clientId)
      .maybeSingle();
    return jsonRes({
      ok: true,
      configured: Boolean(consumerKey && consumerSecret),
      connected: Boolean(data?.oauth_token),
      updated_at: data?.updated_at || null,
    });
  }

  if (!consumerKey || !consumerSecret) {
    return jsonRes(
      { ok: false, error: "fatsecret_secrets_not_configured" },
      503,
    );
  }

  if (action === "start") {
    const returnUrl = paramStr(payload, url, "return_url", "return_url");
    if (!returnUrl) {
      return jsonRes({ ok: false, error: "missing_return_url" }, 400);
    }
    if (!isAllowedReturnUrl(returnUrl)) {
      return jsonRes({ ok: false, error: "invalid_return_url" }, 400);
    }

    // 이미 연결된 회원(oauth_token 있음)의 start 는 진행 중인 request_token 을 덮어쓰지 않는다 (v11 · H5)
    //   · 기본: 아무것도 바꾸지 않고 200 { ok:true, already_connected:true } — 클라이언트는 [연결됨]으로 전환
    //   · 명시적 재연결(force=1)일 때만 기존 oauth_token 을 유지한 채 request_token 을 새로 발급한다
    const forceRaw = payload.force !== undefined ? payload.force : url.searchParams.get("force");
    const force = forceRaw === 1 || forceRaw === true || forceRaw === "1" || forceRaw === "true";
    if (!force) {
      const { data: existing } = await sb
        .from("pt_fatsecret_tokens")
        .select("oauth_token")
        .eq("client_id", clientId)
        .maybeSingle();
      if (existing?.oauth_token) {
        return jsonRes({ ok: true, already_connected: true });
      }
    }

    const callbackUrl =
      `${selfBase}?action=callback&client_id=${encodeURIComponent(clientId)}&return_url=${encodeURIComponent(returnUrl)}`;
    const reqTokenUrl = "https://authentication.fatsecret.com/oauth/request_token";
    const signed = await signOAuth1(
      "POST",
      reqTokenUrl,
      {
        oauth_consumer_key: consumerKey,
        oauth_callback: callbackUrl,
      },
      consumerSecret,
    );

    const body = Object.keys(signed)
      .map((k) => `${rfc3986(k)}=${rfc3986(signed[k])}`)
      .join("&");

    let resp: Response;
    let text = "";
    try {
      resp = await fetch(reqTokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      text = await resp.text();
    } catch {
      return jsonRes({ ok: false, error: "request_token_failed" }, 502);
    }
    const parsed = new URLSearchParams(text);
    const reqToken = parsed.get("oauth_token");
    const reqSecret = parsed.get("oauth_token_secret");

    if (!resp.ok || !reqToken || !reqSecret) {
      return jsonRes(
        { ok: false, error: "request_token_failed", status: resp.status, detail: text },
        502,
      );
    }

    const { error: upErr } = await sb.from("pt_fatsecret_tokens").upsert({
      client_id: clientId,
      request_token: reqToken,
      request_token_secret: reqSecret,
      updated_at: new Date().toISOString(),
    });
    if (upErr) {
      return jsonRes({ ok: false, error: "db_upsert_failed", detail: upErr.message }, 500);
    }

    // 토큰·PIN 은 URL 에 싣지 않는다 — 회원 화면이 돌려받은 auth_url 로 이동한다
    const authUrl =
      `https://authentication.fatsecret.com/oauth/authorize?oauth_token=${encodeURIComponent(reqToken)}`;
    return jsonRes({ ok: true, auth_url: authUrl });
  }

  if (action === "sync") {
    const dateStr = paramStr(payload, url, "date", "date");

    const { data: tok } = await sb
      .from("pt_fatsecret_tokens")
      .select("oauth_token, oauth_token_secret")
      .eq("client_id", clientId)
      .maybeSingle();

    if (!tok?.oauth_token || !tok?.oauth_token_secret) {
      return jsonRes({ ok: false, error: "not_connected" }, 404);
    }

    const epochDays = toEpochDays(dateStr);
    const apiBase = "https://platform.fatsecret.com/rest/server.api";
    const signed = await signOAuth1(
      "GET",
      apiBase,
      {
        oauth_consumer_key: consumerKey,
        oauth_token: tok.oauth_token,
        method: "food_entries.get.v2",
        format: "json",
        date: String(epochDays),
      },
      consumerSecret,
      tok.oauth_token_secret,
    );

    const qs = Object.keys(signed)
      .map((k) => `${rfc3986(k)}=${rfc3986(signed[k])}`)
      .join("&");

    let resp: Response;
    try {
      resp = await fetch(`${apiBase}?${qs}`, {
        method: "GET",
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
    } catch {
      return jsonRes({ ok: false, error: "fatsecret_api_error", detail: "timeout" }, 502);
    }
    // 502·503 HTML 오류 페이지처럼 JSON 이 아닌 응답이 와도 SyntaxError 500 으로 죽지 않는다
    let data: any = null;
    try {
      const text = await resp.text();
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!resp.ok || !data || typeof data !== "object") {
      return jsonRes({ ok: false, error: "fatsecret_api_error", status: resp.status }, 502);
    }
    if (data?.error) {
      return jsonRes({ ok: false, error: "fatsecret_api_error", detail: data.error }, 502);
    }

    const rawEntry = data?.food_entries?.food_entry;
    const entries: Record<string, unknown>[] = Array.isArray(rawEntry)
      ? rawEntry
      : rawEntry
      ? [rawEntry]
      : [];

    // 음식 목록(entries): 항목별 이름·kcal·탄단지·식사 구분 — 최대 50개, 기존 필드는 그대로 유지 (v9)
    //   · 하루 총합(kcal·탄·단·지·비율)도 이 정제된 mealEntries 와 같은 규칙·같은 50개 상한으로 합산해
    //     응답의 total 과 entries 합계가 항상 일치한다 (entries_count 는 팻시크릿 원본 전체 개수 그대로)
    const mealEntries = entries.slice(0, MAX_MEAL_ENTRIES).map((item) => ({
      name: fsEntryName(item),
      kcal: fsEntryKcal(item?.calories),
      carbs: fsEntryGram(item?.carbohydrate),
      protein: fsEntryGram(item?.protein),
      fat: fsEntryGram(item?.fat),
      meal: fsMealLabel(item?.meal),
    }));
    const totalKcal = mealEntries.reduce((sum, item) => sum + item.kcal, 0);
    const carbs = round1(
      mealEntries.reduce((sum, item) => sum + item.carbs, 0),
    );
    const protein = round1(
      mealEntries.reduce((sum, item) => sum + item.protein, 0),
    );
    const fat = round1(mealEntries.reduce((sum, item) => sum + item.fat, 0));
    const macro_ratio = macroRatio(carbs, protein, fat);

    return jsonRes({
      ok: true,
      date: dateStr || null,
      epoch_days: epochDays,
      kcal: totalKcal,
      carbs,
      protein,
      fat,
      macro_ratio,
      entries_count: entries.length,
      entries: mealEntries,
    });
  }

  return jsonRes({ ok: false, error: "unknown_action" }, 400);
});
