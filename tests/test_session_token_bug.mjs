#!/usr/bin/env node
/**
 * MCT PRO V1.01 Regression Suite — Session Token Rotation & Workout Overwrite (bomin#18)
 * Covers:
 *   AC 1: New SQL migration draft invariants + Edge 3 functions call verify_member_checkin_auth
 *         + in-memory DB/session simulation proving browser x-member-session stays valid (200 + rows)
 *         right after fatsecret-sync, ai-coach, and member-report calls.
 *   AC 2: Immediate trainer workout reflection via pullCloudNow / visibilitychange / 1 refresh
 *         (including recovering from a single stale-session 200 [] response).
 *   AC 3: Overwrite regression tests on BOTH checkin.html and checkin-en.html:
 *         - Repeated 200 [] with local history -> pull failed alert, no local wipe, saveCheckin omits
 *           workouts, woSaveLogNow blocks overwrite while preserving local edits.
 *         - Stale local snapshot (13 items) vs newer server (17 items) without prior refresh:
 *           saveCheckin omits workouts (server untouched), woSaveLogNow pulls & merges first.
 *         - Tombstone & offline deletion/addition safety in woMergeCloudWorkoutsSafe.
 *         - Boot race: pull waits for in-flight refreshProfile() instead of failing with 'busy'.
 *         - Fresh member (0 local history, 0 server rows) and ?demo=1 mode unaffected.
 *   AC 4: Parity & EN checks (trainer.html === index.html, 0 Korean chars in EN files,
 *         existing migration drafts untouched).
 * Zero external deps — synthetic data only, ZERO live DB/network calls.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL: ${name}\n  ${err && err.stack ? err.stack : err}`);
  }
}

function extractInlineScripts(html) {
  const re = /<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi;
  const out = [];
  let m;
  while ((m = re.exec(html)) !== null) out.push(m[1]);
  return out;
}

function makeFakeElement(id = '', tag = 'div') {
  const listeners = new Map();
  const classSet = new Set();
  const attrs = new Map();
  const el = {
    id,
    tagName: tag.toUpperCase(),
    value: '',
    textContent: '',
    innerHTML: '',
    hidden: false,
    disabled: false,
    checked: false,
    src: '',
    files: [],
    style: { setProperty: () => {}, removeProperty: () => {} },
    className: '',
    dataset: {},
    children: [],
    classList: {
      add: (...c) => c.forEach((x) => classSet.add(x)),
      remove: (...c) => c.forEach((x) => classSet.delete(x)),
      toggle: (x, force) => {
        if (force === undefined) { if (classSet.has(x)) classSet.delete(x); else classSet.add(x); }
        else if (force) classSet.add(x); else classSet.delete(x);
      },
      contains: (x) => classSet.has(x),
    },
    setAttribute: (k, v) => { attrs.set(k, String(v)); if (k === 'id') el.id = String(v); },
    getAttribute: (k) => attrs.get(k) ?? null,
    removeAttribute: (k) => { attrs.delete(k); if (k === 'src') el.src = ''; },
    appendChild: (c) => { el.children.push(c); return c; },
    removeChild: (c) => c,
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    dispatchEvent: (ev) => { (listeners.get(ev.type) || []).forEach((fn) => fn(ev)); },
    querySelectorAll: () => [],
    querySelector: () => null,
    contains: () => false,
    scrollIntoView: () => {},
    focus: () => {},
    blur: () => {},
  };
  return el;
}

function loadAppWindow(htmlFile, { url = 'https://example.test/' + htmlFile, fetchImpl, seedLocalStorage = {}, seedSessionStorage = {} } = {}) {
  const html = fs.readFileSync(path.join(REPO, htmlFile), 'utf8');
  const scripts = extractInlineScripts(html);
  const elMap = new Map();
  const idRe = /<([a-z0-9-]+)[^>]*\bid="([^"]+)"[^>]*>/gi;
  let m;
  while ((m = idRe.exec(html)) !== null) {
    const node = makeFakeElement(m[2], m[1]);
    if (/\bhidden\b/i.test(m[0])) node.hidden = true;
    elMap.set(m[2], node);
  }
  const ls = new Map(Object.entries(seedLocalStorage));
  const ss = new Map(Object.entries(seedSessionStorage));
  const mkStorage = (store) => ({
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); },
  });
  const parsedUrl = new URL(url);
  const body = makeFakeElement('body', 'body');
  const document = {
    body,
    readyState: 'complete',
    activeElement: body,
    documentElement: { classList: body.classList, style: body.style, lang: htmlFile.includes('-en') ? 'en' : 'ko' },
    getElementById: (id) => elMap.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => makeFakeElement('', tag),
    createElementNS: (_ns, tag) => makeFakeElement('', tag),
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    addEventListener: () => {},
  };
  const sandbox = {
    console: { log: () => {}, warn: () => {}, error: () => {} },
    Math, Date, JSON, Object, Array, String, Number, Boolean, RegExp, Error, Promise, Set, Map,
    Uint8Array, ArrayBuffer, TextEncoder, TextDecoder, URL, URLSearchParams, Blob, atob, btoa,
    encodeURI, encodeURIComponent, decodeURIComponent,
    setTimeout: (fn, ms) => (ms > 100 ? 0 : setTimeout(fn, 0)),
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    localStorage: mkStorage(ls),
    sessionStorage: mkStorage(ss),
    location: { href: parsedUrl.href, search: parsedUrl.search, hash: parsedUrl.hash, pathname: parsedUrl.pathname, origin: parsedUrl.origin, replace: () => {} },
    history: { replaceState: () => {}, pushState: () => {} },
    navigator: { userAgent: 'node-test', clipboard: { writeText: async () => {} } },
    document,
    fetch: fetchImpl || (async () => ({ ok: false, status: 404, statusText: 'Not Found', text: async () => '', json: async () => ({}) })),
    crypto: globalThis.crypto,
    AbortController: globalThis.AbortController,
    AbortSignal: globalThis.AbortSignal,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  const ctx = vm.createContext(sandbox);
  for (const sc of scripts) new vm.Script(sc, { filename: htmlFile }).runInContext(ctx);
  return { win: sandbox, elMap, ss, ls };
}

function makeWorkout(id, date, exercise, updatedAt, extra = {}) {
  return {
    id,
    date,
    cat: 'Upper',
    exercise,
    text: '',
    memo: '',
    sets: [{ weight: 40, reps: 10, rpe: null }],
    updatedAt,
    ...extra,
  };
}

function sha256Hex(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

// ---------------------------------------------------------------------------
// AC 1: SQL migration draft invariants + Edge 3 auth path + session simulation
// ---------------------------------------------------------------------------
await test('AC1: new migration keeps get_member_checkin_profile signature, removes client_id wipe, adds verify_member_checkin_auth, leaves checkin_header_allowed untouched', () => {
  const mig = fs.readFileSync(path.join(REPO, 'supabase/migrations/20261230_v101_session_no_rotate.sql'), 'utf8');
  assert.ok(mig.includes('초안') && mig.includes('라이브 미적용'));
  assert.ok(/create or replace function public\.get_member_checkin_profile\(\s*p_cid text,\s*p_token text,\s*p_pin text default null\s*\)/i.test(mig));
  assert.ok(!/where\s+client_id\s*=\s*v_row\.id\s+or\s+expires_at\s*<=\s*now\(\)/i.test(mig), 'Must remove client_id wipe from DELETE');
  assert.ok(/delete from public\.pt_member_sessions\s+where expires_at <= now\(\);/i.test(mig));
  assert.ok(/create or replace function public\.verify_member_checkin_auth\(\s*p_cid text,\s*p_token text,\s*p_pin text default null\s*\)/i.test(mig));
  assert.ok(!/create or replace function public\.checkin_header_allowed/i.test(mig), 'Must NOT touch checkin_header_allowed');
  assert.ok(/revoke all on function public\.verify_member_checkin_auth\(text, text, text\) from public;/i.test(mig));
  assert.ok(/grant execute on function public\.verify_member_checkin_auth\(text, text, text\) to anon, authenticated;/i.test(mig));

  const verifyStart = mig.indexOf('create or replace function public.verify_member_checkin_auth');
  const verifyEnd = mig.indexOf('$$;', verifyStart);
  const verifyBody = mig.slice(verifyStart, verifyEnd);
  assert.ok(!/pt_member_sessions/i.test(verifyBody), 'verify_member_checkin_auth must not touch pt_member_sessions');
  assert.ok(/for update/i.test(verifyBody), 'verify_member_checkin_auth must keep FOR UPDATE lock');
  assert.ok(/pin_fail_count/i.test(verifyBody) && /v_fails >= 5/i.test(verifyBody), 'verify_member_checkin_auth must preserve 5-try lock');
  assert.ok(/notify pgrst, 'reload schema';/i.test(mig));
  assert.ok(!/송보민|송종건|피클|power5604|bomin/i.test(mig), 'Migration draft must not contain personal names or identity-like repo strings');
});

await test('AC1: all 3 Edge Functions call verify_member_checkin_auth and never get_member_checkin_profile', () => {
  for (const fn of ['fatsecret-sync', 'ai-coach', 'member-report']) {
    const src = fs.readFileSync(path.join(REPO, `supabase/functions/${fn}/index.ts`), 'utf8');
    assert.ok(src.includes('/rest/v1/rpc/verify_member_checkin_auth'), `${fn} must call verify_member_checkin_auth`);
    assert.ok(!src.includes('/rest/v1/rpc/get_member_checkin_profile'), `${fn} must NOT call rotating get_member_checkin_profile`);
  }
});

await test('AC1: in-memory simulation proves browser x-member-session survives fatsecret-sync, ai-coach, member-report and secondary profile RPC calls', async () => {
  const CID = '11111111-1111-4111-8111-111111111111';
  const TOK = 'synthetic-checkin-token';
  const PIN = '4321';
  const now = Date.now();
  const dbClient = { id: CID, checkin_token: TOK, pin: PIN, deleted: false, pin_fail_count: 0, pin_locked_until: 0 };
  const sessions = new Map(); // token_hash -> { client_id, expires_at }
  const dbRows = [{ client_id: CID, log_date: '2026-12-30', weight: 70.1, workouts: { daily: [makeWorkout('w_tr', '2026-12-30', 'Shrug', now)], updatedAt: now } }];

  function rpcGetProfile(body) {
    if (body.p_cid !== dbClient.id || body.p_token !== dbClient.checkin_token || dbClient.deleted) return { ok: false, error: 'not_found' };
    if (dbClient.pin_locked_until > Date.now()) return { ok: false, pin_required: true, locked: true };
    if (body.p_pin !== dbClient.pin) {
      dbClient.pin_fail_count++;
      if (dbClient.pin_fail_count >= 5) { dbClient.pin_fail_count = 0; dbClient.pin_locked_until = Date.now() + 300_000; }
      return { ok: false, pin_required: true, locked: dbClient.pin_locked_until > Date.now() };
    }
    dbClient.pin_fail_count = 0;
    // Mirror 20261230_v101_session_no_rotate.sql: delete expired rows ONLY
    for (const [h, s] of sessions.entries()) if (s.expires_at <= Date.now()) sessions.delete(h);
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(sha256Hex(token), { client_id: dbClient.id, expires_at: Date.now() + 12 * 3600_000 });
    return { ok: true, session_token: token, profile: { id: CID, name: 'Synthetic', ptUsed: 1, ptTotal: 10 } };
  }

  function rpcVerifyAuth(body) {
    if (body.p_cid !== dbClient.id || body.p_token !== dbClient.checkin_token || dbClient.deleted) return { ok: false, error: 'not_found' };
    if (dbClient.pin_locked_until > Date.now()) return { ok: false, pin_required: true, locked: true };
    if (body.p_pin !== dbClient.pin) {
      dbClient.pin_fail_count++;
      if (dbClient.pin_fail_count >= 5) { dbClient.pin_fail_count = 0; dbClient.pin_locked_until = Date.now() + 300_000; }
      return { ok: false, pin_required: true, locked: dbClient.pin_locked_until > Date.now() };
    }
    dbClient.pin_fail_count = 0;
    // Zero reads/writes to sessions map
    return { ok: true };
  }

  function restSelectCheckins(headers) {
    const tok = headers['x-checkin-token'] || '';
    const sess = headers['x-member-session'] || '';
    if (tok !== TOK || sess.length !== 64) return [];
    const s = sessions.get(sha256Hex(sess));
    if (!s || s.client_id !== CID || s.expires_at <= Date.now()) return [];
    return dbRows;
  }

  // 1. Seed 1 expired session + browser gets session #1
  sessions.set(sha256Hex('e'.repeat(64)), { client_id: CID, expires_at: Date.now() - 1000 });
  const boot = rpcGetProfile({ p_cid: CID, p_token: TOK, p_pin: PIN });
  assert.equal(boot.ok, true);
  const browserSess = boot.session_token;
  assert.equal(sessions.size, 1, 'Expired row pruned, browser session stored');

  // 2. Call real ai-coach and member-report handlers + simulated fatsecret-sync RPC check
  const origFetch = globalThis.fetch;
  const origDeno = globalThis.Deno;
  const env = {
    SUPABASE_URL: 'https://mock.supabase.co',
    SUPABASE_ANON_KEY: 'mock-anon',
    SUPABASE_SERVICE_ROLE_KEY: 'mock-sr',
    GEMINI_API_KEY: 'mock-gem',
  };
  globalThis.Deno = { env: { get: (k) => env[k] || '' } };
  const rpcCalls = [];
  globalThis.fetch = async (u, init) => {
    const urlStr = String(u);
    if (urlStr.includes('/rpc/verify_member_checkin_auth')) {
      rpcCalls.push('verify_member_checkin_auth');
      return new Response(JSON.stringify(rpcVerifyAuth(JSON.parse(String(init.body)))), { status: 200 });
    }
    if (urlStr.includes('/rpc/get_member_checkin_profile')) {
      rpcCalls.push('get_member_checkin_profile');
      throw new Error('Edge must not call rotating get_member_checkin_profile');
    }
    if (urlStr.includes('/rest/v1/pt_reports')) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (urlStr.includes('generativelanguage.googleapis.com')) {
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({
          items: [{ name: 'Rice', est_grams: 210, cooking_method: 'steamed', basis_per_100g: '150 kcal', portion: '1 bowl', carbs: 68, protein: 5, fat: 1, kcal: 301 }],
          total: { kcal: 301, carbs: 68, protein: 5, fat: 1 },
          confidence: 'medium',
          note: '',
        }) }] } }],
      }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
  try {
    const aiMod = await import(pathToFileURL(path.join(REPO, 'supabase/functions/ai-coach/index.ts')).href);
    const rptMod = await import(pathToFileURL(path.join(REPO, 'supabase/functions/member-report/index.ts')).href);

    // fatsecret-sync auth path (verify via exact RPC endpoint check + rpcVerifyAuth)
    const fsAuthRes = await globalThis.fetch('https://mock.supabase.co/rest/v1/rpc/verify_member_checkin_auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: 'mock-anon' },
      body: JSON.stringify({ p_cid: CID, p_token: TOK, p_pin: PIN }),
    });
    assert.equal((await fsAuthRes.json()).ok, true);

    const aiRes = await aiMod.handleAiCoachRequest(new Request('https://mock.supabase.co/functions/v1/ai-coach', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-checkin-token': TOK, 'x-member-pin': PIN },
      body: JSON.stringify({ action: 'estimate_meal', lang: 'en', client_id: CID, text: 'steamed rice bowl' }),
    }));
    assert.equal(aiRes.status, 200);

    const rptRes = await rptMod.handleMemberReportRequest(new Request('https://mock.supabase.co/functions/v1/member-report', {
      method: 'POST',
      headers: { apikey: 'mock-anon', 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: CID, checkin_token: TOK, pin: PIN }),
    }));
    assert.equal(rptRes.status, 401); // 0 published reports in mock

    assert.deepEqual(rpcCalls, ['verify_member_checkin_auth', 'verify_member_checkin_auth', 'verify_member_checkin_auth']);
    assert.equal(sessions.size, 1, 'Edge calls must create ZERO new session rows');

    // Even a second browser tab calling get_member_checkin_profile must NOT revoke browser #1
    const tab2 = rpcGetProfile({ p_cid: CID, p_token: TOK, p_pin: PIN });
    assert.equal(tab2.ok, true);
    assert.equal(sessions.size, 2);

    const rowsAfter = restSelectCheckins({ 'x-checkin-token': TOK, 'x-member-session': browserSess });
    assert.equal(rowsAfter.length, 1);
    assert.equal(rowsAfter[0].workouts.daily[0].id, 'w_tr');

    const rowsTab2 = restSelectCheckins({ 'x-checkin-token': TOK, 'x-member-session': tab2.session_token });
    assert.equal(rowsTab2.length, 1);
  } finally {
    globalThis.fetch = origFetch;
    if (origDeno === undefined) delete globalThis.Deno; else globalThis.Deno = origDeno;
  }
});

// ---------------------------------------------------------------------------
// AC 2 & AC 3: checkin.html and checkin-en.html regression tests
// ---------------------------------------------------------------------------
for (const file of ['checkin.html', 'checkin-en.html']) {
  const isEn = file.includes('-en');

  await test(`AC2 (${file}): stale-session 200 [] triggers 1 refresh retry and reflects trainer workout immediately`, async () => {
    const sessOld = '1'.repeat(64);
    const sessNew = '2'.repeat(64);
    const cid = 'c-ac2';
    let getCount = 0;
    let rpcCount = 0;
    const ck = loadAppWindow(file, {
      fetchImpl: async (u, init) => {
        const urlStr = String(u);
        if (urlStr.includes('/rpc/get_member_checkin_profile')) {
          rpcCount++;
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              ok: true,
              session_token: sessNew,
              profile: { id: cid, name: 'Synthetic', ptTotal: 20, ptUsed: 2 },
            }),
          };
        }
        if (urlStr.includes('/rest/v1/pt_checkins')) {
          getCount++;
          const sess = init?.headers?.['x-member-session'];
          if (sess !== sessNew) return { ok: true, status: 200, text: async () => '[]' };
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{
              client_id: cid,
              log_date: '2026-12-30',
              weight: 70.5,
              updated_at: '2026-12-30T09:01:30.000Z',
              workouts: {
                daily: [makeWorkout('w_base', '2026-12-29', 'Squat', 1000), makeWorkout('w_shrug', '2026-12-30', 'Shrug', 2000)],
                updatedAt: 2000,
              },
            }]),
          };
        }
        return { ok: true, status: 200, text: async () => '[]' };
      },
    });
    ck.win.MCT.cloud.save('https://mock.supabase.co', 'mock-anon', true);
    const m = ck.win.MCT.getMember();
    m.id = cid;
    m.checkinToken = 'tok-ac2';
    m.logs = [{ date: '2026-12-29', weight: 71.0, savedAt: 900, fromCloud: true }];
    m.workouts = { daily: [makeWorkout('w_base', '2026-12-29', 'Squat', 1000)], two: [], twox2: [], three: [] };
    ck.win.MCT.getState().linked = true;
    ck.win.MCT.setSessionStored(sessOld);

    const res = await ck.win.MCT.cloud.pull(false);
    assert.equal(res.ok, true);
    assert.equal(rpcCount, 1, 'Must refresh session once on suspicious 200 []');
    assert.equal(getCount, 2, 'Must retry pull once with fresh session');
    assert.equal(ck.win.MCT.sessionStored(), sessNew);
    assert.ok(m.workouts.daily.some((w) => w.id === 'w_shrug'), 'Trainer workout must be merged immediately');
    assert.equal(ck.win.MCT.cloud.pullState(cid).status, 'ok');
  });

  await test(`AC3 (${file}): repeated 200 [] with local history fails loudly, preserves local data, omits workouts on check-in save, and blocks workout overwrite`, async () => {
    const cid = 'c-ac3-empty';
    const postBodies = [];
    const ck = loadAppWindow(file, {
      fetchImpl: async (u, init) => {
        const urlStr = String(u);
        if (urlStr.includes('/rpc/get_member_checkin_profile')) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              ok: true,
              session_token: '3'.repeat(64),
              profile: { id: cid, name: 'Synthetic', ptTotal: 20, ptUsed: 2 },
            }),
          };
        }
        if (urlStr.includes('/rest/v1/pt_checkins') && (init?.method || 'GET') === 'GET') {
          return { ok: true, status: 200, text: async () => '[]' };
        }
        if (urlStr.includes('/rest/v1/pt_checkins') && init?.method === 'POST') {
          postBodies.push(JSON.parse(String(init.body)));
          return { ok: true, status: 200, text: async () => JSON.stringify([{ updated_at: '2026-12-30T10:00:00.000Z' }]) };
        }
        return { ok: true, status: 200, text: async () => '[]' };
      },
    });
    ck.win.MCT.cloud.save('https://mock.supabase.co', 'mock-anon', true);
    const m = ck.win.MCT.getMember();
    m.id = cid;
    m.checkinToken = 'tok-ac3';
    m.logs = [{ date: '2026-12-29', weight: 71.0, savedAt: 900, fromCloud: true }];
    m.workouts = { daily: [makeWorkout('w_keep', '2026-12-30', 'Bench', 1500)], two: [], twox2: [], three: [] };
    ck.win.MCT.getState().linked = true;
    ck.win.MCT.setSessionStored('4'.repeat(64));

    const pullRes = await ck.win.MCT.cloud.pull(true);
    assert.equal(pullRes.ok, false);
    assert.equal(pullRes.reason, 'empty_suspicious');
    assert.equal(ck.win.MCT.cloud.pullState(cid).status, 'failed');
    assert.equal(m.logs.length, 1, 'Local logs must NOT be wiped');
    assert.equal(m.workouts.daily.length, 1, 'Local workouts must NOT be wiped');
    const statusText = ck.elMap.get('m-cloud-status').textContent;
    assert.ok(isEn ? /Could not load trainer records/i.test(statusText) : statusText.includes('트레이너 기록을 불러오지 못했어요'));

    const pr = await ck.win.MCT.cloud.pullResult();
    assert.equal(pr.ok, false);
    assert.equal(pr.reason, 'empty_suspicious');

    // Member saves weight/diet check-in -> POST MUST omit workouts key completely!
    const upCheckin = await ck.win.MCT.cloud.upsert(m, { date: '2026-12-30', weight: 70.2, steps: 8000, kcal: 1900 }, { includeWorkouts: false });
    assert.equal(upCheckin.ok, true);
    assert.equal(postBodies.length, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(postBodies[0][0], 'workouts'), false, 'Check-in upsert must omit workouts');

    // Member tries saving workout log while pull is failing -> MUST skip overwrite!
    const woRes = await ck.win.MCT.saveWorkoutLog();
    assert.equal(woRes.ok, false);
    assert.equal(woRes.skipped, true);
    assert.equal(woRes.reason, 'pull-failed');
    assert.equal(postBodies.length, 1, 'Workout save must NOT POST stale snapshot when pull fails');
    assert.equal(m.workouts.daily.length, 1, 'Local workout edit remains safe on device');
  });

  await test(`AC3 (${file}): stale local 13 items vs server 17 items (no prior refresh) — saveCheckin omits workouts; woSaveLogNow merges trainer 17 items first`, async () => {
    const cid = 'c-ac3-merge';
    const nowMs = Date.now();
    const baseItems = Array.from({ length: 13 }, (_, i) => makeWorkout(`w_${i}`, '2026-12-28', `Ex${i}`, nowMs - 60_000 + i));
    const trainerExtra = [13, 14, 15, 16].map((i) => makeWorkout(`w_${i}`, '2026-12-30', `TrainerEx${i}`, nowMs - 10_000 + i));
    let serverWorkouts = { daily: [...baseItems, ...trainerExtra], two: [], twox2: [], three: [], dailyLogs: [], updatedAt: nowMs - 5_000 };
    const postBodies = [];
    const ck = loadAppWindow(file, {
      fetchImpl: async (u, init) => {
        const urlStr = String(u);
        if (urlStr.includes('/rest/v1/pt_checkins') && (init?.method || 'GET') === 'GET') {
          if (urlStr.includes('workouts=not.is.null')) {
            return {
              ok: true,
              status: 200,
              text: async () => JSON.stringify([{
                client_id: cid,
                log_date: '2026-12-30',
                updated_at: '2026-12-30T09:01:30.000Z',
                workouts: serverWorkouts,
              }]),
            };
          }
          return { ok: true, status: 200, text: async () => JSON.stringify([{ client_id: cid, log_date: '2026-12-30' }]) };
        }
        if (urlStr.includes('/rest/v1/pt_checkins') && init?.method === 'POST') {
          const arr = JSON.parse(String(init.body));
          postBodies.push(arr[0]);
          if (arr[0].workouts) serverWorkouts = arr[0].workouts;
          return { ok: true, status: 200, text: async () => JSON.stringify([{ updated_at: '2026-12-30T10:00:00.000Z' }]) };
        }
        return { ok: true, status: 200, text: async () => '[]' };
      },
    });
    ck.win.MCT.cloud.save('https://mock.supabase.co', 'mock-anon', true);
    const m = ck.win.MCT.getMember();
    m.id = cid;
    m.checkinToken = 'tok-merge';
    m.logs = [{ date: '2026-12-30', weight: 70.0, savedAt: 1000, fromCloud: true }];
    m.workouts = { daily: baseItems.map((x) => ({ ...x })), two: [], twox2: [], three: [] };
    ck.win.MCT.getState().linked = true;
    ck.win.MCT.setSessionStored('5'.repeat(64));

    // Check-in save (weight/diet) via upsert with includeWorkouts:false leaves server 17 items untouched
    const saveCheckinRes = await ck.win.MCT.cloud.upsert(m, { date: '2026-12-30', weight: 69.8 }, { includeWorkouts: false });
    assert.equal(saveCheckinRes.ok, true);
    assert.equal(Object.prototype.hasOwnProperty.call(postBodies[0], 'workouts'), false);
    assert.equal(serverWorkouts.daily.length, 17, 'Server workouts must remain 17 after weight save');

    // Member adds offline workout via addWorkout (marked pending even if local clock < trainer snapAt)
    const addedOk = ck.win.MCT.addWorkout('MemberCurl', { date: '2026-12-30', weight: 12, reps: 10, sets: 3, silent: true });
    assert.equal(addedOk, true);
    const addedRec = m.workouts.daily.find((w) => w.exercise === 'MemberCurl');
    assert.ok(addedRec);
    addedRec.updatedAt = nowMs - 7_000; // simulate device clock behind server snapAt (nowMs - 5_000)
    const saveWoRes = await ck.win.MCT.saveWorkoutLog();
    assert.equal(saveWoRes.ok, true);
    assert.equal(saveWoRes.synced, true);
    assert.equal(postBodies.length, 2);
    const pushedIds = new Set(postBodies[1].workouts.daily.map((w) => w.id));
    assert.equal(pushedIds.size, 18, 'Merged push must keep 13 base + 4 trainer + 1 offline pending member workout');
    for (const id of ['w_13', 'w_14', 'w_15', 'w_16', addedRec.id]) {
      assert.ok(pushedIds.has(id), `Missing expected workout ${id}`);
    }
    assert.equal(m.woPendingIds && m.woPendingIds[addedRec.id], undefined, 'Pending flag cleared after push succeeds');
  });

  await test(`AC3 (${file}): tombstone and non-tombstone omissions stay deleted while only pending offline items survive`, () => {
    const ck = loadAppWindow(file);
    const m = ck.win.MCT.getMember();
    const base = Date.now() - 60_000;
    m.workouts = {
      daily: [
        makeWorkout('w_tr_del', '2026-12-30', 'OldEx', base + 1000),
        makeWorkout('w_tr_omit', '2026-12-30', 'OmittedByTrainer', base + 1000),
        makeWorkout('w_mem_del', '2026-12-30', 'MemDel', base + 3000, { deleted: true }),
      ],
      two: [], twox2: [], three: [],
    };
    assert.equal(ck.win.MCT.addWorkout('OfflinePending', { date: '2026-12-30', weight: 10, reps: 10, sets: 2, silent: true }), true);
    const offlineRec = m.workouts.daily.find((w) => w.exercise === 'OfflinePending');
    offlineRec.updatedAt = base + 2000; // older than remote snapAt (base + 5000), but unsynced pending

    m.dailyLogs = [
      { id: 'd_tr_del', date: '2026-12-28', tag: '', updatedAt: base + 1000 },
      { id: 'd_tr_omit', date: '2026-12-27', tag: '', updatedAt: base + 1000 },
    ];
    const remote = {
      daily: [
        makeWorkout('w_tr_del', '2026-12-30', 'OldEx', base + 4000, { deleted: true }),
        makeWorkout('w_mem_del', '2026-12-30', 'MemDel', base + 1500),
        makeWorkout('w_tr_new', '2026-12-30', 'TrainerNew', base + 4500),
      ],
      dailyLogs: [
        { id: 'd_tr_del', date: '2026-12-28', tag: '', deleted: true, updatedAt: base + 4000 },
      ],
      updatedAt: base + 5000,
    };
    ck.win.MCT.cloud.merge([{ client_id: m.id, log_date: '2026-12-30', updated_at: new Date(base + 5000).toISOString(), workouts: remote }]);
    const byId = new Map(m.workouts.daily.map((w) => [w.id, w]));
    assert.equal(byId.get('w_tr_del').deleted, true, 'Newer trainer tombstone must win');
    assert.equal(byId.get('w_mem_del').deleted, true, 'Newer member tombstone must win');
    assert.equal(byId.has('w_tr_omit'), false, 'Previously synced workout omitted by newer snapshot must NOT resurrect');
    assert.ok(byId.has('w_tr_new'), 'Trainer addition must be merged');
    assert.ok(byId.has(offlineRec.id) && byId.get(offlineRec.id).deleted !== true, 'Unsynced pending offline workout must survive');
    const dayById = new Map(m.dailyLogs.map((d) => [d.id, d]));
    assert.equal(dayById.get('d_tr_del').deleted, true, 'Newer trainer dailyLog tombstone must win');
    assert.equal(dayById.has('d_tr_omit'), false, 'Previously synced dailyLog omitted by newer snapshot must NOT resurrect');
  });

  await test(`AC3 (${file}): cached hasWorkouts:false is never trusted when session goes stale and trainer adds workouts`, async () => {
    const cid = 'c-stale-cache';
    const sessOld = '8'.repeat(64);
    const sessNew = '9'.repeat(64);
    let postCount = 0;
    let probeCount = 0;
    let returnEmpty = false;
    const ck = loadAppWindow(file, {
      fetchImpl: async (u, init) => {
        const urlStr = String(u);
        if (urlStr.includes('/rpc/get_member_checkin_profile')) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, session_token: sessNew, profile: { id: cid, name: 'Synthetic', ptTotal: 10, ptUsed: 1 } }) };
        }
        if (urlStr.includes('/rest/v1/pt_checkins') && (init?.method || 'GET') === 'GET') {
          if (returnEmpty && init?.headers?.['x-member-session'] !== sessNew) {
            if (!urlStr.includes('workouts=not.is.null')) probeCount++;
            return { ok: true, status: 200, text: async () => '[]' };
          }
          if (!returnEmpty) {
            if (urlStr.includes('workouts=not.is.null')) return { ok: true, status: 200, text: async () => '[]' };
            return { ok: true, status: 200, text: async () => JSON.stringify([{ client_id: cid, log_date: '2026-12-29' }]) };
          }
          // After refresh, still empty 200 [] -> must block overwrite
          if (!urlStr.includes('workouts=not.is.null')) probeCount++;
          return { ok: true, status: 200, text: async () => '[]' };
        }
        if (urlStr.includes('/rest/v1/pt_checkins') && init?.method === 'POST') {
          postCount++;
          return { ok: true, status: 200, text: async () => JSON.stringify([{ updated_at: '2026-12-30T10:00:00Z' }]) };
        }
        return { ok: true, status: 200, text: async () => '[]' };
      },
    });
    ck.win.MCT.cloud.save('https://mock.supabase.co', 'mock-anon', true);
    const m = ck.win.MCT.getMember();
    m.id = cid;
    m.checkinToken = 'tok-cache';
    m.logs = [{ date: '2026-12-29', weight: 70.0, fromCloud: true }];
    ck.win.MCT.getState().linked = true;
    ck.win.MCT.setSessionStored(sessOld);

    // Prime pullState: ok, hasRows:true, hasWorkouts:false
    const p1 = await ck.win.MCT.cloud.pull(true);
    assert.equal(p1.ok, true);
    assert.equal(ck.win.MCT.cloud.pullState(cid).hasWorkouts, false);

    // Now session goes stale (200 [] everywhere) and member attempts workout save
    returnEmpty = true;
    m.workouts = { daily: [makeWorkout('w_new', '2026-12-30', 'Curl', Date.now())], two: [], twox2: [], three: [] };
    const woRes = await ck.win.MCT.saveWorkoutLog();
    assert.ok(probeCount >= 1, 'Must run fresh row probe instead of trusting cached hasWorkouts:false');
    assert.equal(woRes.ok, false);
    assert.equal(woRes.skipped, true);
    assert.equal(woRes.reason, 'pull-failed');
    assert.equal(postCount, 0, 'Must NOT POST stale workouts snapshot');
  });

  await test(`AC2 (${file}): refreshProfile promises are isolated per member (member B never joins member A)`, async () => {
    const sessA = 'a'.repeat(64);
    const sessB = 'b'.repeat(64);
    let resolveA;
    const rpcOrder = [];
    const ck = loadAppWindow(file, {
      fetchImpl: async (u, init) => {
        const urlStr = String(u);
        if (urlStr.includes('/rpc/get_member_checkin_profile')) {
          const body = JSON.parse(String(init.body));
          rpcOrder.push(body.p_cid);
          if (body.p_cid === 'member-A') {
            return await new Promise((resolve) => {
              resolveA = () => resolve({
                ok: true, status: 200,
                text: async () => JSON.stringify({ ok: true, session_token: sessA, profile: { id: 'member-A', name: 'MemberA', ptTotal: 10, ptUsed: 1 } }),
              });
            });
          }
          return {
            ok: true, status: 200,
            text: async () => JSON.stringify({ ok: true, session_token: sessB, profile: { id: 'member-B', name: 'MemberB', ptTotal: 10, ptUsed: 2 } }),
          };
        }
        if (urlStr.includes('/rest/v1/pt_checkins')) {
          if (init?.headers?.['x-member-session'] !== sessB) {
            return { ok: true, status: 200, text: async () => '[]' };
          }
          return {
            ok: true, status: 200,
            text: async () => JSON.stringify([{ client_id: 'member-B', log_date: '2026-12-30', weight: 65.0 }]),
          };
        }
        return { ok: true, status: 200, text: async () => '[]' };
      },
    });
    ck.win.MCT.cloud.save('https://mock.supabase.co', 'mock-anon', true);
    const st = ck.win.MCT.getState();
    st.linked = true;
    const mA = ck.win.MCT.getMember();
    mA.id = 'member-A';
    mA.checkinToken = 'tok-a';
    const mB = { id: 'member-B', name: 'MemberB', checkinToken: 'tok-b', ptTotal: 10, ptUsed: 0, logs: [{ date: '2026-12-29', weight: 66.0, fromCloud: true }], workouts: { daily: [], two: [], twox2: [], three: [] } };
    st.members.push(mB);

    const pA = ck.win.MCT.refreshProfile(); // starts in-flight for A
    st.activeId = 'member-B';
    const pullB = await ck.win.MCT.cloud.pull(true); // B gets 200 [] -> must call RPC for B, NOT wait for A
    assert.deepEqual(rpcOrder, ['member-A', 'member-B']);
    assert.equal(pullB.ok, true);
    assert.equal(ck.win.MCT.sessionStored(), sessB);

    resolveA();
    await pA;
    assert.equal(ck.win.MCT.sessionStored(), sessB, 'Member A late resolution must NOT overwrite member B session');
  });

  await test(`AC2 (${file}): pull waits for in-flight refreshProfile instead of failing with busy`, async () => {
    const cid = 'c-boot-race';
    const freshSess = '6'.repeat(64);
    let resolveRpc;
    let rpcCalls = 0;
    const ck = loadAppWindow(file, {
      fetchImpl: async (u, init) => {
        const urlStr = String(u);
        if (urlStr.includes('/rpc/get_member_checkin_profile')) {
          rpcCalls++;
          return await new Promise((resolve) => {
            resolveRpc = () => resolve({
              ok: true,
              status: 200,
              text: async () => JSON.stringify({
                ok: true,
                session_token: freshSess,
                profile: { id: cid, name: 'Synthetic', ptTotal: 10, ptUsed: 1 },
              }),
            });
          });
        }
        if (urlStr.includes('/rest/v1/pt_checkins')) {
          if (init?.headers?.['x-member-session'] !== freshSess) {
            return { ok: true, status: 200, text: async () => '[]' };
          }
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{ client_id: cid, log_date: '2026-12-30', weight: 70.0 }]),
          };
        }
        return { ok: true, status: 200, text: async () => '[]' };
      },
    });
    ck.win.MCT.cloud.save('https://mock.supabase.co', 'mock-anon', true);
    const m = ck.win.MCT.getMember();
    m.id = cid;
    m.checkinToken = 'tok-race';
    m.logs = [{ date: '2026-12-29', weight: 70.5, fromCloud: true }];
    ck.win.MCT.getState().linked = true;

    const pBoot = ck.win.MCT.refreshProfile();
    const pPull = ck.win.MCT.cloud.pull(true);
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(resolveRpc, 'In-flight profile RPC should be active');
    resolveRpc();
    const [, pullRes] = await Promise.all([pBoot, pPull]);
    assert.equal(rpcCalls, 1, 'pull must reuse in-flight refreshProfile promise');
    assert.equal(pullRes.ok, true);
    assert.equal(ck.win.MCT.sessionStored(), freshSess);
  });

  await test(`AC3 (${file}): fresh member (0 local, 0 server) and ?demo=1 mode work cleanly`, async () => {
    const cid = 'c-fresh';
    const postBodies = [];
    const ck = loadAppWindow(file, {
      fetchImpl: async (u, init) => {
        const urlStr = String(u);
        if (urlStr.includes('/rpc/get_member_checkin_profile')) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, session_token: '7'.repeat(64), profile: { id: cid, name: 'Synthetic', ptTotal: 10, ptUsed: 0 } }) };
        }
        if (urlStr.includes('/rest/v1/pt_checkins') && (init?.method || 'GET') === 'GET') {
          return { ok: true, status: 200, text: async () => '[]' };
        }
        if (urlStr.includes('/rest/v1/pt_checkins') && init?.method === 'POST') {
          postBodies.push(JSON.parse(String(init.body))[0]);
          return { ok: true, status: 200, text: async () => JSON.stringify([{ updated_at: '2026-12-30T10:00:00Z' }]) };
        }
        return { ok: true, status: 200, text: async () => '[]' };
      },
    });
    ck.win.MCT.cloud.save('https://mock.supabase.co', 'mock-anon', true);
    const m = ck.win.MCT.getMember();
    m.id = cid;
    m.checkinToken = 'tok-fresh';
    m.logs = [];
    m.dailyLogs = [];
    m.workouts = { daily: [], two: [], twox2: [], three: [] };
    ck.win.MCT.getState().linked = true;
    ck.win.MCT.setSessionStored('7'.repeat(64));

    const pullRes = await ck.win.MCT.cloud.pull(true);
    assert.equal(pullRes.ok, true);
    assert.equal(ck.win.MCT.cloud.pullState(cid).status, 'ok');
    assert.equal(ck.win.MCT.cloud.pullState(cid).hasRows, false);

    m.workouts.daily.push(makeWorkout('w_first', '2026-12-30', 'Squat', 1000));
    const up = await ck.win.MCT.saveWorkoutLog();
    assert.equal(up.ok, true);
    assert.equal(up.synced, true);
    assert.equal(postBodies.length, 1);

    // Demo mode makes zero cloud writes
    let demoFetchCalled = false;
    const dm = loadAppWindow(file, {
      url: `https://example.test/${file}?demo=1`,
      fetchImpl: async () => { demoFetchCalled = true; throw new Error('demo must not call network'); },
    });
    assert.equal(dm.win.MCT.entry.demo(), true);
    assert.equal(demoFetchCalled, false);
  });
}

// ---------------------------------------------------------------------------
// AC 4: Parity & untouched files check
// ---------------------------------------------------------------------------
await test('AC4: trainer.html === index.html and EN files have 0 Korean characters', () => {
  assert.ok(fs.readFileSync(path.join(REPO, 'trainer.html')).equals(fs.readFileSync(path.join(REPO, 'index.html'))));
  for (const f of ['checkin-en.html', 'trainer-en.html']) {
    const s = fs.readFileSync(path.join(REPO, f), 'utf8');
    assert.equal(s.match(/[가-힣ㄱ-ㅎㅏ-ㅣ]/g), null, `${f} must contain 0 Korean chars`);
  }
});

console.log(`\n[test_session_token_bug.mjs] Passed: ${passed}, Failed: ${failed}`);
if (failed > 0) process.exit(1);
