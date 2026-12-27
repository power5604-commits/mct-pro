#!/usr/bin/env node
/**
 * MCT PRO V1.01 Hardening Test Suite (Issue #6)
 * Covers:
 *   1. pt_checkins pagination (limit=1000, offset progression, dedupe, maxPages cap, atomic failure)
 *   2. ai-coach trainer JWT actions (ot_summary, coach_draft), auth isolation, anonymization, rate limit
 *   3. REST PIN oracle block (session_token migration draft + client x-member-session header & 401 retry)
 * Zero external deps — synthetic data only, ZERO live DB/network calls.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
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
    scrollIntoView: () => {},
    focus: () => {},
    blur: () => {},
  };
  return el;
}

function loadAppWindow(htmlFile, { url = 'https://example.test/' + htmlFile, fetchImpl, seedLocalStorage = {}, seedSessionStorage = {}, warnSpy } = {}) {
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
  const fakeConsole = {
    log: () => {},
    warn: (...args) => { if (warnSpy) warnSpy(...args); },
    error: () => {},
  };
  const sandbox = {
    console: fakeConsole,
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

function isoDaysAgo(n) {
  const d = new Date(Date.UTC(2026, 11, 27));
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// 0. Static & SQL Migration Draft Checks
// ---------------------------------------------------------------------------
await test('trainer.html === index.html and EN files have 0 Korean characters', () => {
  assert.ok(fs.readFileSync(path.join(REPO, 'trainer.html')).equals(fs.readFileSync(path.join(REPO, 'index.html'))));
  for (const f of ['trainer-en.html', 'checkin-en.html']) {
    const s = fs.readFileSync(path.join(REPO, f), 'utf8');
    assert.equal(s.match(/[가-힣ㄱ-ㅎㅏ-ㅣ]/g), null, `${f} must contain 0 Korean chars`);
  }
});

await test('limit=2000 removed from trainer.html and trainer-en.html', () => {
  for (const f of ['trainer.html', 'trainer-en.html']) {
    const s = fs.readFileSync(path.join(REPO, f), 'utf8');
    assert.ok(!s.includes('limit=2000'), `${f} must not contain limit=2000`);
  }
});

await test('SQL migration drafts (Step 1 transitional + Step 3 finalize) satisfy security & zero-downtime invariants', () => {
  const step1 = fs.readFileSync(path.join(REPO, 'supabase/migrations/20261227_v101_pin_session.sql'), 'utf8');
  assert.ok(/create table if not exists public\.pt_member_sessions/i.test(step1));
  assert.ok(/token_hash\s+text\s+primary key/i.test(step1));
  assert.ok(/revoke all on table public\.pt_member_sessions from anon/i.test(step1));
  assert.ok(/gen_random_bytes\(32\)/i.test(step1));
  assert.ok(/digest\(v_session_token,\s*'sha256'\)/i.test(step1));
  assert.ok(/interval '12 hours'/i.test(step1));
  assert.ok(/x-member-session/i.test(step1));
  assert.ok(step1.includes('무중단 배포 순서'));
  assert.ok(step1.includes('20261227_v101_pin_session_finalize.sql'));

  const step3 = fs.readFileSync(path.join(REPO, 'supabase/migrations/20261227_v101_pin_session_finalize.sql'), 'utf8');
  const fnIdx = step3.indexOf('function public.checkin_header_allowed');
  assert.ok(fnIdx > 0);
  const fnBody = step3.slice(fnIdx);
  assert.ok(!/v_hdr\s*->>\s*'x-member-pin'/i.test(fnBody), 'finalize migration must NOT read x-member-pin');
  assert.ok(/x-member-session/i.test(fnBody));
  assert.ok(/digest\(v_sess,\s*'sha256'\)/i.test(fnBody));
});

// ---------------------------------------------------------------------------
// 1. pt_checkins Pagination Tests
// ---------------------------------------------------------------------------
await test('pagination fetches 1000 + 1000 + 137 = 2,137 rows in desc order with 0 duplicates', async () => {
  const makeRows = (start, count) =>
    Array.from({ length: count }, (_, i) => ({
      client_id: 'cid-page-test',
      client_name: '합성회원',
      log_date: isoDaysAgo(start + i),
      weight: 70 + ((start + i) % 5),
      updated_at: '2026-12-27T00:00:00.000Z',
    }));
  const pages = [makeRows(0, 1000), makeRows(1000, 1000), makeRows(2000, 137)];
  const seenUrls = [];
  const tr = loadAppWindow('trainer.html', {
    fetchImpl: async (u) => {
      seenUrls.push(String(u));
      const parsed = new URL(String(u));
      const offset = Number(parsed.searchParams.get('offset') || '0');
      const pageIdx = Math.floor(offset / 1000);
      return { ok: true, status: 200, text: async () => JSON.stringify(pages[pageIdx] || []) };
    },
  });
  tr.win.MCT.cloud.save('https://mock.supabase.co', 'mock-anon');
  const rows = await tr.win.MCT.cloud.pullRows('cid-page-test');
  assert.equal(rows.length, 2137);
  const keys = new Set(rows.map((r) => `${r.client_id}|${r.log_date}`));
  assert.equal(keys.size, 2137);
  assert.ok(seenUrls.some((u) => u.includes('limit=1000&offset=0')));
  assert.ok(seenUrls.some((u) => u.includes('limit=1000&offset=1000')));
  assert.ok(seenUrls.some((u) => u.includes('limit=1000&offset=2000')));
  assert.ok(rows[0].log_date > rows[rows.length - 1].log_date, 'Must stay sorted log_date desc');
});

await test('pagination deduplicates overlapping keys keeping newer updated_at', async () => {
  const pages = [
    [
      { client_id: 'c1', log_date: '2026-12-27', weight: 70, updated_at: '2026-12-27T01:00:00Z' },
      { client_id: 'c1', log_date: '2026-12-26', weight: 71, updated_at: '2026-12-26T01:00:00Z' },
    ],
    [
      { client_id: 'c1', log_date: '2026-12-26', weight: 71.5, updated_at: '2026-12-26T09:00:00Z' },
    ],
  ];
  const tr = loadAppWindow('trainer-en.html', {
    fetchImpl: async (u) => {
      const offset = Number(new URL(String(u)).searchParams.get('offset') || '0');
      const idx = Math.floor(offset / 2);
      return { ok: true, status: 200, text: async () => JSON.stringify(pages[idx] || []) };
    },
  });
  tr.win.MCT.cloud.save('https://mock.supabase.co', 'mock-anon');
  const rows = await tr.win.MCT.cloud.pullRowsPaged('c1', { pageSize: 2, maxPages: 10 });
  assert.equal(rows.length, 2);
  const dec26 = rows.find((r) => r.log_date === '2026-12-26');
  assert.equal(dec26.weight, 71.5, 'Newer updated_at duplicate must win');
});

await test('pagination rejects completely when page 2 fails (no partial overwrite)', async () => {
  const tr = loadAppWindow('trainer.html', {
    fetchImpl: async (u) => {
      const offset = Number(new URL(String(u)).searchParams.get('offset') || '0');
      if (offset === 0) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify(Array.from({ length: 1000 }, (_, i) => ({ client_id: 'c1', log_date: isoDaysAgo(i) }))),
        };
      }
      return { ok: false, status: 500, statusText: 'Server Error', text: async () => JSON.stringify({ message: 'boom' }) };
    },
  });
  tr.win.MCT.cloud.save('https://mock.supabase.co', 'mock-anon');
  await assert.rejects(() => tr.win.MCT.cloud.pullRows('c1'), /boom/);
});

await test('pagination stops cleanly at maxPages safety cap with warning', async () => {
  const warnings = [];
  const tr = loadAppWindow('trainer.html', {
    warnSpy: (...args) => warnings.push(args.join(' ')),
    fetchImpl: async (u) => {
      const offset = Number(new URL(String(u)).searchParams.get('offset') || '0');
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([{ client_id: 'c1', log_date: isoDaysAgo(offset) }]),
      };
    },
  });
  tr.win.MCT.cloud.save('https://mock.supabase.co', 'mock-anon');
  const rows = await tr.win.MCT.cloud.pullRowsPaged('c1', { pageSize: 1, maxPages: 3 });
  assert.equal(rows.length, 3);
  assert.ok(warnings.some((w) => w.includes('safety cap')));
});

// ---------------------------------------------------------------------------
// 2. Trainer AI Anonymization Helpers (ot_summary / coach_draft)
// ---------------------------------------------------------------------------
await test('trainer AI client builders strip all PII/identifiers', () => {
  const tr = loadAppWindow('trainer.html');
  const otAnon = tr.win.MCT.aiTrainer.buildOtInquiry({
    id: 'ot-secret-id',
    name: '홍길동',
    phone: '010-1234-5678',
    email: 'secret@example.com',
    sex: 'm',
    height: 176,
    weight: 78.2,
    experience: 'novice',
    goal: 'diet,posture',
    preferred_time: 'weekday_evening',
    memo: 'Call 홍길동 at 010-1234-5678 or secret@example.com ' + 'x'.repeat(700),
  });
  const otStr = JSON.stringify(otAnon);
  for (const s of ['ot-secret-id', '홍길동', '010-1234-5678', 'secret@example.com']) {
    assert.ok(!otStr.includes(s), `OT inquiry leaked PII: ${s}`);
  }
  assert.ok(otAnon.memo.length <= 500, 'OT memo must be capped at 500 chars');

  const digest = tr.win.MCT.aiTrainer.buildCoachDigest({
    id: 'client-secret-id',
    name: '홍길동',
    coachNote: 'INTERNAL_SECRET',
    memberProfile: { phone: '010-9999-8888' },
    logs: [{ date: '2026-12-20', weight: 75, kcal: 2000, steps: 8000, memo: 'PRIVATE_MEMO' }],
    workouts: { daily: [{ date: '2026-12-20', exercise: '백스쿼트', sets: [{ weight: 80, reps: 8 }] }] },
  });
  const dStr = JSON.stringify(digest);
  for (const s of ['client-secret-id', '홍길동', 'INTERNAL_SECRET', '010-9999-8888', 'PRIVATE_MEMO']) {
    assert.ok(!dStr.includes(s), `Coach digest leaked PII: ${s}`);
  }
  assert.equal(digest.pr.length, 1);
  assert.equal(digest.pr[0].name, 'Squat');
});

// ---------------------------------------------------------------------------
// 3. Edge Function ai-coach Unit Tests (trainer JWT vs member auth isolation)
// ---------------------------------------------------------------------------
const aiMod = await import(path.join(REPO, 'supabase/functions/ai-coach/index.ts'));
{
  const origFetch = globalThis.fetch;
  const origDeno = globalThis.Deno;
  const env = {
    SUPABASE_URL: 'https://mock.supabase.co',
    SUPABASE_ANON_KEY: 'mock-anon-key',
    GEMINI_API_KEY: 'mock-gemini-key',
    GEMINI_MODEL: 'gemini-3.5-flash-lite',
  };
  globalThis.Deno = { env: { get: (k) => env[k] || '' } };

  await test('ai-coach rejects ot_summary when JWT missing, invalid, other account, or member headers only', async () => {
    globalThis.fetch = async (u, init) => {
      if (String(u).includes('/auth/v1/user')) {
        const auth = init?.headers?.Authorization || '';
        if (auth === 'Bearer other-user') return new Response(JSON.stringify({ id: 'u2', email: 'other@example.com' }), { status: 200 });
        return new Response(JSON.stringify({ error: 'invalid' }), { status: 401 });
      }
      throw new Error('Unexpected fetch: ' + u);
    };
    const cases = [
      { headers: { 'Content-Type': 'application/json' } }, // no auth
      { headers: { 'Content-Type': 'application/json', 'x-checkin-token': 'tok', 'x-member-pin': '1234' } }, // member headers only
      { headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer bad-jwt' } }, // invalid jwt
      { headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer other-user' } }, // wrong email
    ];
    for (const c of cases) {
      const req = new Request('https://mock.supabase.co/functions/v1/ai-coach', {
        method: 'POST',
        headers: c.headers,
        body: JSON.stringify({ action: 'ot_summary', lang: 'ko', inquiry: { gender: 'm', goals: ['diet'] } }),
      });
      const res = await aiMod.handleAiCoachRequest(req);
      assert.equal(res.status, 401);
    }
  });

  await test('ai-coach blocks trainer JWT alone from calling member action estimate_meal', async () => {
    globalThis.fetch = async () => { throw new Error('Should not reach Gemini or Auth for estimate_meal without member token'); };
    const req = new Request('https://mock.supabase.co/functions/v1/ai-coach', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer trainer-valid' },
      body: JSON.stringify({ action: 'estimate_meal', text: 'rice' }),
    });
    const res = await aiMod.handleAiCoachRequest(req);
    assert.ok(res.status === 400 || res.status === 401);
  });

  await test('ai-coach ot_summary strips PII before calling Gemini and returns valid schema', async () => {
    let sentGeminiBody = '';
    globalThis.fetch = async (u, init) => {
      if (String(u).includes('/auth/v1/user')) {
        return new Response(JSON.stringify({ id: 'trainer-uid-1', email: 'power5604@gmail.com' }), { status: 200 });
      }
      if (String(u).includes('generativelanguage.googleapis.com')) {
        sentGeminiBody = String(init.body || '');
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({
            summary: ['Point 1', 'Point 2', 'Point 3'],
            first4Weeks: ['Plan 1', 'Plan 2'],
            questions: ['Q1?', 'Q2?'],
          }) }] } }],
        }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };
    const req = new Request('https://mock.supabase.co/functions/v1/ai-coach', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer trainer-valid' },
      body: JSON.stringify({
        action: 'ot_summary',
        lang: 'en',
        inquiry: {
          name: 'DO_NOT_SEND_NAME',
          phone: '010-1111-2222',
          gender: 'f',
          height_cm: 165,
          weight_kg: 60,
          experience: 'beginner',
          goals: ['diet'],
          time_slot: 'weekday_morning',
          memo: 'Beginner goal contact 010-9999-8888 mail@example.com',
        },
      }),
    });
    const res = await aiMod.handleAiCoachRequest(req);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.action, 'ot_summary');
    assert.equal(data.result.summary.length, 3);
    assert.equal(data.result.first4Weeks.length, 2);
    assert.equal(data.result.questions.length, 2);
    assert.ok(!sentGeminiBody.includes('DO_NOT_SEND_NAME'));
    assert.ok(!sentGeminiBody.includes('010-1111-2222'));
    assert.ok(!sentGeminiBody.includes('010-9999-8888'));
    assert.ok(!sentGeminiBody.includes('mail@example.com'));
  });

  await test('ai-coach coach_draft works and enforces 10 req/min trainer uid rate limit', async () => {
    globalThis.fetch = async (u) => {
      if (String(u).includes('/auth/v1/user')) {
        return new Response(JSON.stringify({ id: 'trainer-uid-rate', email: 'power5604@gmail.com' }), { status: 200 });
      }
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({
          draft: 'Great progress this week! Keep hitting your protein target and stay consistent.',
        }) }] } }],
      }), { status: 200 });
    };
    let lastStatus = 0;
    for (let i = 0; i < 11; i++) {
      const req = new Request('https://mock.supabase.co/functions/v1/ai-coach', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer trainer-valid' },
        body: JSON.stringify({
          action: 'coach_draft',
          lang: 'en',
          digest: { days: 7, avgKcal: 2000, avgProtein: 140, avgSteps: 8000, checkinDays: 5, totalDays: 7 },
        }),
      });
      const res = await aiMod.handleAiCoachRequest(req);
      lastStatus = res.status;
      if (i === 0) {
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.action, 'coach_draft');
        assert.ok(body.result.draft.length > 10);
      }
    }
    assert.equal(lastStatus, 429, '11th trainer AI call in 60s must return 429');
  });

  globalThis.fetch = origFetch;
  if (origDeno === undefined) delete globalThis.Deno; else globalThis.Deno = origDeno;
}

// ---------------------------------------------------------------------------
// 4. Member checkin.html Session Token Header Tests
// ---------------------------------------------------------------------------
await test('checkin.html cloudHeaders sends x-member-session and NEVER x-member-pin', () => {
  const ck = loadAppWindow('checkin.html');
  const m = ck.win.MCT.getMember();
  m.checkinToken = 'tok-abc';
  ck.win.MCT.setSessionStored('a'.repeat(64));
  const restH = ck.win.MCT.cloudHeaders(m, {});
  assert.equal(restH['x-checkin-token'], 'tok-abc');
  assert.equal(restH['x-member-session'], 'a'.repeat(64));
  assert.equal(restH['x-member-pin'], undefined, 'REST cloudHeaders MUST NOT send x-member-pin');
});

await test('checkin.html edgeAuthHeaders preserves x-member-pin for Edge RPC auth', () => {
  const ck = loadAppWindow('checkin.html');
  const m = ck.win.MCT.getMember();
  m.checkinToken = 'tok-abc';
  ck.ss.set('mct_checkin_pin_v1_' + m.id, '4321');
  const edgeH = ck.win.MCT.edgeAuthHeaders(m, {});
  assert.equal(edgeH['x-checkin-token'], 'tok-abc');
  assert.equal(edgeH['x-member-pin'], '4321');
});

await test('checkin.html stores session_token on unlockPin and retries REST once on 401', async () => {
  const sess1 = 'b'.repeat(64);
  const sess2 = 'c'.repeat(64);
  let pullAttempts = 0;
  const seenSessions = [];
  const ck = loadAppWindow('checkin.html', {
    fetchImpl: async (u, init) => {
      const urlStr = String(u);
      if (urlStr.includes('/rpc/get_member_checkin_profile')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            session_token: pullAttempts === 0 ? sess1 : sess2,
            profile: { id: 'm1', name: '합성', ptTotal: 20, ptUsed: 5 },
          }),
        };
      }
      if (urlStr.includes('/rest/v1/pt_checkins')) {
        pullAttempts++;
        seenSessions.push(init?.headers?.['x-member-session'] || '');
        assert.equal(init?.headers?.['x-member-pin'], undefined, 'pt_checkins REST must NOT carry x-member-pin');
        if (pullAttempts === 1) {
          return { ok: false, status: 401, statusText: 'Unauthorized', text: async () => JSON.stringify({ message: 'expired' }) };
        }
        return { ok: true, status: 200, text: async () => JSON.stringify([{ client_id: 'm1', log_date: '2026-12-27', weight: 72.1 }]) };
      }
      return { ok: true, status: 200, text: async () => '[]' };
    },
  });
  ck.win.MCT.cloud.save('https://mock.supabase.co', 'mock-anon', true);
  const m = ck.win.MCT.getMember();
  m.id = 'm1';
  m.checkinToken = 'tok-ok';
  ck.win.MCT.getState().linked = true;
  // Seed expired session token
  ck.win.MCT.setSessionStored(sess1);
  const rows = await ck.win.MCT.cloud.pullRows();
  assert.equal(rows.length, 1);
  assert.equal(pullAttempts, 2, 'Should retry REST once after reissuing session via RPC');
  assert.equal(seenSessions[0], sess1);
  assert.equal(seenSessions[1], sess2);
  assert.equal(ck.win.MCT.sessionStored(), sess2);
});

await test('checkin-en.html mirrors session_token removal of x-member-pin cleanly', () => {
  const ckEn = loadAppWindow('checkin-en.html');
  const m = ckEn.win.MCT.getMember();
  m.checkinToken = 'tok-en';
  ckEn.win.MCT.setSessionStored('d'.repeat(64));
  const h = ckEn.win.MCT.cloudHeaders(m, {});
  assert.equal(h['x-member-session'], 'd'.repeat(64));
  assert.equal(h['x-member-pin'], undefined);
});

console.log(`\n[test_v101_hardening.mjs] Passed: ${passed}, Failed: ${failed}`);
if (failed > 0) process.exit(1);
