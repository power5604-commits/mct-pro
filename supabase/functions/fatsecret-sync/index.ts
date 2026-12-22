import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-checkin-token",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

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
    headers: { ...CORS_HEADERS, "Content-Type": "application/json; charset=utf-8" },
  });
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
  const sb = createClient(supabaseUrl, serviceRoleKey);

  if (action === "status") {
    const clientId = url.searchParams.get("client_id") || "";
    if (!clientId) return jsonRes({ ok: false, error: "missing_client_id" }, 400);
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

  const selfBase = `${supabaseUrl}/functions/v1/fatsecret-sync`;

  if (action === "start") {
    const clientId = url.searchParams.get("client_id") || "";
    const returnUrl = url.searchParams.get("return_url") || "";
    if (!clientId || !returnUrl) {
      return jsonRes({ ok: false, error: "missing_client_id_or_return_url" }, 400);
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

    const resp = await fetch(reqTokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    const text = await resp.text();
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

    const authUrl =
      `https://authentication.fatsecret.com/oauth/authorize?oauth_token=${encodeURIComponent(reqToken)}`;
    return Response.redirect(authUrl, 302);
  }

  if (action === "callback") {
    const clientId = url.searchParams.get("client_id") || "";
    const returnUrl = url.searchParams.get("return_url") || "";
    const oauthToken = url.searchParams.get("oauth_token") || "";
    const oauthVerifier = url.searchParams.get("oauth_verifier") || "";

    if (!clientId || !oauthToken || !oauthVerifier) {
      return jsonRes({ ok: false, error: "missing_oauth_callback_params" }, 400);
    }

    const { data: row } = await sb
      .from("pt_fatsecret_tokens")
      .select("request_token_secret")
      .eq("client_id", clientId)
      .maybeSingle();

    if (!row?.request_token_secret) {
      return jsonRes({ ok: false, error: "missing_request_token_secret" }, 400);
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
      row?.request_token_secret || "",
    );

    const qs = Object.keys(signed)
      .map((k) => `${rfc3986(k)}=${rfc3986(signed[k])}`)
      .join("&");

    const resp = await fetch(`${accessUrl}?${qs}`, {
      method: "GET",
    });
    const text = await resp.text();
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

    if (returnUrl) {
      const dest = new URL(returnUrl);
      dest.searchParams.set("fs", "connected");
      return Response.redirect(dest.toString(), 302);
    }
    return jsonRes({ ok: true, connected: true });
  }

  if (action === "sync") {
    let payload: { client_id?: string; date?: string } = {};
    if (req.method === "POST") {
      try {
        payload = await req.json();
      } catch {
        payload = {};
      }
    }
    const clientId = payload.client_id || url.searchParams.get("client_id") || "";
    const dateStr = payload.date || url.searchParams.get("date") || "";
    if (!clientId) return jsonRes({ ok: false, error: "missing_client_id" }, 400);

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

    const resp = await fetch(`${apiBase}?${qs}`, { method: "GET" });
    const data = await resp.json();

    if (data?.error) {
      return jsonRes({ ok: false, error: "fatsecret_api_error", detail: data.error }, 502);
    }

    const rawEntry = data?.food_entries?.food_entry;
    const entries: Record<string, unknown>[] = Array.isArray(rawEntry)
      ? rawEntry
      : rawEntry
      ? [rawEntry]
      : [];
    const totalKcal = Math.round(
      entries.reduce((sum: number, item: Record<string, unknown>) => {
        const cal = Number(item?.calories ?? 0);
        return sum + (Number.isFinite(cal) ? cal : 0);
      }, 0),
    );
    // 탄·단·지(g): 항목별 carbohydrate · protein · fat 합계 (소수 1자리)
    const carbs = round1(
      entries.reduce((sum, item) => sum + fsGram(item?.carbohydrate), 0),
    );
    const protein = round1(
      entries.reduce((sum, item) => sum + fsGram(item?.protein), 0),
    );
    const fat = round1(
      entries.reduce((sum, item) => sum + fsGram(item?.fat), 0),
    );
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
    });
  }

  return jsonRes({ ok: false, error: "unknown_action" }, 400);
});
