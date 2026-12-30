#!/usr/bin/env node
/**
 * MCT PRO V1.01 · Integrated Progress Report Test Suite (Issue #5)
 * Uses synthetic members and dummy data only. ZERO live DB/network calls.
 * Edge Function TS import: direct import on Node 22.6+/26, or automatic
 * sucrase transform fallback on Node 20 (fails loudly with exit code 1 if
 * neither is available — never silently skips the 3 security tests).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

// ---------------------------------------------------------------------------
// 1. Minimal DOM + script extraction harness (no jsdom required)
// ---------------------------------------------------------------------------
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
    dispatchEvent: (ev) => {
      const arr = listeners.get(ev.type) || [];
      arr.forEach((fn) => fn(ev));
    },
    querySelectorAll: () => [],
    querySelector: () => null,
    scrollIntoView: () => {},
    focus: () => {},
    blur: () => {},
  };
  return el;
}

function loadAppWindow(htmlFile, { url = 'https://example.test/' + htmlFile, fetchImpl, seedLocalStorage = {} } = {}) {
  const html = fs.readFileSync(path.join(REPO, htmlFile), 'utf8');
  const scripts = extractInlineScripts(html);
  assert.ok(scripts.length >= 1, `${htmlFile} must contain inline script`);

  // Pre-create elements for every id="..." in HTML
  const elMap = new Map();
  const idRe = /<([a-z0-9-]+)[^>]*\bid="([^"]+)"[^>]*>/gi;
  let m;
  while ((m = idRe.exec(html)) !== null) {
    const tag = m[1];
    const id = m[2];
    const rawTag = m[0];
    const node = makeFakeElement(id, tag);
    if (/\bhidden\b/i.test(rawTag)) node.hidden = true;
    elMap.set(id, node);
  }

  const ls = new Map(Object.entries(seedLocalStorage));
  const ss = new Map();
  const mkStorage = (store) => ({
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); },
  });

  const parsedUrl = new URL(url);
  const body = makeFakeElement('body', 'body');
  const docListeners = new Map();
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
    addEventListener: (ev, fn) => {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    },
  };

  const sandbox = {
    console,
    Math,
    Date,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Promise,
    Set,
    Map,
    Uint8Array,
    ArrayBuffer,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    Blob,
    atob,
    btoa,
    encodeURI,
    encodeURIComponent,
    decodeURIComponent,
    setTimeout: (fn, ms) => (ms > 100 ? 0 : setTimeout(fn, 0)),
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    localStorage: mkStorage(ls),
    sessionStorage: mkStorage(ss),
    location: {
      href: parsedUrl.href,
      search: parsedUrl.search,
      hash: parsedUrl.hash,
      pathname: parsedUrl.pathname,
      origin: parsedUrl.origin,
      replace: () => {},
    },
    history: { replaceState: () => {}, pushState: () => {} },
    navigator: { userAgent: 'node-test', clipboard: { writeText: async () => {} } },
    document,
    fetch: fetchImpl || (async () => ({ ok: false, status: 404, statusText: 'Not Found', text: async () => '', json: async () => ({}) })),
    crypto: globalThis.crypto,
    addEventListener: () => {},
    removeEventListener: () => {},
    AbortController: globalThis.AbortController,
    AbortSignal: globalThis.AbortSignal,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  const ctx = vm.createContext(sandbox);
  for (const sc of scripts) {
    new vm.Script(sc, { filename: htmlFile }).runInContext(ctx);
  }
  return { win: sandbox, doc: document, elMap, scripts };
}

// ---------------------------------------------------------------------------
// 2. Synthetic member fixture (zero real personal info)
// ---------------------------------------------------------------------------
const SYNTHETIC_MEMBER = {
  id: '11111111-1111-4111-8111-111111111111',
  name: '합성회원A',
  ptTotal: 20,
  ptUsed: 18,
  coachNote: 'INTERNAL_COACH_NOTE_SECRET',
  checkinToken: 'TOKEN_SECRET_XYZ',
  pin: '9999',
  memberProfile: { phone: '010-0000-0000', sex: 'm', age: 34, height: 175, weight: 78 },
  calc: {
    sex: 'm',
    age: 34,
    height: 175,
    weight: 78,
    activity: 1.55,
    contractStart: '2026-10-01',
    nextGoal: 'Squat 100kg',
  },
  prescribed: [
    { id: 'pr1', cat: '하체', exercise: '백스쿼트', weight: 80, reps: 8, sets: 4, text: 'INTERNAL_TEXT_NOTE' },
  ],
  logs: [
    { date: '2026-10-01', weight: 78.4, steps: 7000, kcal: 2100, macros: { carbs: 220, protein: 140, fat: 65 }, period: true, memo: 'SECRET_MEMO_1', meals: [{ name: '김밥' }] },
    { date: '2026-10-15', weight: 76.2, steps: 8000, kcal: 2000, macros: { carbs: 200, protein: 150, fat: 55 }, period: false, memo: 'SECRET_MEMO_2', meals: [{ name: '닭가슴살' }] },
    // All-null / period-only row must NOT count as a check-in record
    { date: '2026-10-20', weight: null, steps: null, kcal: null, cond: '', memo: '', sleep: '', videoUrl: '', period: true },
    { date: '2026-12-24', weight: 72.2, steps: 9000, kcal: 1900, macros: { carbs: 180, protein: 160, fat: 60 }, memo: 'SECRET_MEMO_3', meals: [{ name: '샐러드' }] },
  ],
  workouts: {
    daily: [
      { id: 'w1', date: '2026-10-02', exercise: '백스쿼트', sets: [{ weight: 60, reps: 10 }, { weight: 60, reps: 10 }] },
      { id: 'w2', date: '2026-10-05', exercise: '덤벨 벤치 프레스', sets: [{ weight: 20, reps: 10 }, { weight: 20, reps: 10 }] },
      { id: 'w3', date: '2026-10-08', exercise: '루마니안 데드리프트', sets: [{ weight: 70, reps: 8 }, { weight: 70, reps: 8 }] },
      { id: 'w4', date: '2026-12-18', exercise: '백스쿼트', sets: [{ weight: 85, reps: 10 }, { weight: 85, reps: 10 }] },
      { id: 'w5', date: '2026-12-20', exercise: '벤치프레스', sets: [{ weight: 60, reps: 10 }, { weight: 60, reps: 10 }] },
      { id: 'w6', date: '2026-12-22', exercise: '데드리프트', sets: [{ weight: 100, reps: 8 }, { weight: 100, reps: 8 }] },
      // Deleted row must be ignored
      { id: 'w7', date: '2026-12-23', exercise: '스쿼트', deleted: true, sets: [{ weight: 999, reps: 10 }] },
    ],
    two: [],
    twox2: [],
    three: [],
  },
};

// ---------------------------------------------------------------------------
// 3. Static & structural checks
// ---------------------------------------------------------------------------
await test('trainer.html and index.html are byte-identical', () => {
  const t = fs.readFileSync(path.join(REPO, 'trainer.html'));
  const idx = fs.readFileSync(path.join(REPO, 'index.html'));
  assert.ok(t.equals(idx), 'trainer.html must equal index.html');
});

await test('EN HTML files contain zero Korean characters', () => {
  for (const f of ['trainer-en.html', 'checkin-en.html']) {
    const s = fs.readFileSync(path.join(REPO, f), 'utf8');
    const matches = s.match(/[가-힣ㄱ-ㅎㅏ-ㅣ]/g);
    assert.equal(matches, null, `${f} has Korean chars: ${matches ? matches.slice(0, 10).join('') : ''}`);
  }
});

await test('trainer.html keeps original 3-tab #t-main-switch untouched', () => {
  const s = fs.readFileSync(path.join(REPO, 'trainer.html'), 'utf8');
  assert.ok(s.includes('id="t-switch-members"'));
  assert.ok(s.includes('id="t-switch-ot"'));
  assert.ok(s.includes('id="t-switch-setup"'));
  assert.ok(s.includes('id="t-report-modal"'));
  assert.ok(s.includes('id="calc-contract-start"'));
});

await test('SQL migration draft defines pt_reports, RLS, trainer-only policy, private bucket', () => {
  const sql = fs.readFileSync(path.join(REPO, 'supabase/migrations/20261227_v101_reports.sql'), 'utf8');
  assert.ok(/create table if not exists public\.pt_reports/i.test(sql));
  assert.ok(/alter table public\.pt_reports enable row level security/i.test(sql));
  assert.ok(/power5604@gmail\.com/i.test(sql));
  assert.ok(/revoke all on table public\.pt_reports from anon/i.test(sql));
  assert.ok(/'pt-reports',\s*'pt-reports',\s*false/i.test(sql), 'bucket must be private (public=false)');
  assert.ok(/pt_reports_one_published_per_client/i.test(sql));
});

// ---------------------------------------------------------------------------
// 4. Trainer pure logic tests (summary, PR matching, modes, whitelist, magic bytes)
// ---------------------------------------------------------------------------
const trainer = loadAppWindow('trainer.html');
const trRpt = trainer.win.MCT.report;

await test('isCheckinRecord ignores period-only / all-null row', () => {
  assert.equal(trRpt.isCheckinRecord({ date: '2026-10-01', weight: 70 }), true);
  assert.equal(trRpt.isCheckinRecord({ date: '2026-10-20', weight: null, steps: null, kcal: null, period: true }), false);
});

await test('buildPayload computes period, weight, volume growth, consistency, PRs, diet/steps accurately', () => {
  const p = trRpt.buildPayload(SYNTHETIC_MEMBER, { mode: 'renewal', today: '2026-12-24' });
  assert.equal(p.mode, 'renewal');
  assert.equal(p.startDate, '2026-10-01');
  assert.equal(p.endDate, '2026-12-24');
  assert.equal(p.totalDays, 85);
  assert.equal(p.weeks, 12);
  assert.equal(p.weightStart, 78.4);
  assert.equal(p.weightEnd, 72.2);
  assert.equal(p.weightDelta, -6.2);
  assert.equal(p.checkinDays, 3); // period-only row excluded
  assert.equal(p.consistencyPct, Math.round((3 / 85) * 100));
  assert.equal(p.diet.avgKcal, 2000);
  assert.equal(p.diet.avgCarbs, 200);
  assert.equal(p.diet.avgProtein, 150);
  assert.equal(p.diet.avgFat, 60);
  assert.equal(p.diet.avgSteps, 8000);
  // Volume growth: first 14d (Oct 1..14) avg = (1200 + 400 + 1120) / 3 = 906.67; last 14d (Dec 11..24) avg = (1700 + 1200 + 1600) / 3 = 1500
  const expectedGrowth = Math.round(((1500 - (2720 / 3)) / (2720 / 3)) * 100);
  assert.equal(p.volumeGrowthPct, expectedGrowth);
  // PR 3 big lifts (partial match + deleted row ignored)
  assert.equal(p.prs.length, 3);
  assert.deepEqual(
    JSON.parse(JSON.stringify(p.prs.map((x) => ({ key: x.key, firstKg: x.firstKg, bestKg: x.bestKg, deltaKg: x.deltaKg })))),
    [
      { key: 'squat', firstKg: 60, bestKg: 85, deltaKg: 25 },
      { key: 'bench', firstKg: 20, bestKg: 60, deltaKg: 40 },
      { key: 'deadlift', firstKg: 70, bestKg: 100, deltaKg: 30 },
    ]
  );
});

await test('buildPayload contains ZERO forbidden/secret fields', () => {
  const p = trRpt.buildPayload(SYNTHETIC_MEMBER, { mode: 'renewal', today: '2026-12-24' });
  const leaks = trRpt.validateNoSecrets(p);
  assert.equal(leaks.length, 0, 'Expected zero leaked forbidden keys: ' + leaks.join(','));
  const serialized = JSON.stringify(p);
  for (const secret of ['INTERNAL_COACH_NOTE_SECRET', 'TOKEN_SECRET_XYZ', '010-0000-0000', 'SECRET_MEMO_1', '9999', '김밥', 'INTERNAL_TEXT_NOTE']) {
    assert.ok(!serialized.includes(secret), `Secret leaked in payload: ${secret}`);
  }
});

await test('buildPayload handles single weight, zero workouts (no divide-by-zero), and graduation mode', () => {
  const m = {
    id: '22222222-2222-4222-8222-222222222222',
    name: '단일회원',
    ptTotal: 10,
    ptUsed: 10,
    logs: [{ date: '2026-12-24', weight: 65.5 }],
    workouts: { daily: [], two: [], twox2: [], three: [] },
  };
  const p = trRpt.buildPayload(m, { mode: 'graduation', today: '2026-12-24' });
  assert.equal(p.mode, 'graduation');
  assert.equal(p.totalDays, 1);
  assert.equal(p.weightStart, 65.5);
  assert.equal(p.weightDelta, null);
  assert.equal(p.volumeGrowthPct, null);
  assert.equal(p.prs.length, 0);
  assert.ok(p.closingMessage.includes('이어 갈 수 있어요'));
  const html = trRpt.renderHtml(p);
  assert.ok(html.includes('기록 없음'));
  assert.ok(html.includes('성과 리포트'));
});

await test('renewal vs graduation modes produce distinct closing copy', () => {
  const r = trRpt.buildPayload(SYNTHETIC_MEMBER, { mode: 'renewal', today: '2026-12-24' });
  const g = trRpt.buildPayload(SYNTHETIC_MEMBER, { mode: 'graduation', today: '2026-12-24' });
  assert.notEqual(r.closingMessage, g.closingMessage);
  assert.ok(r.closingMessage.includes('다음 사이클'));
  assert.ok(g.closingMessage.includes('이어 갈 수 있어요'));
});

await test('magic-byte detection accepts JPEG/PNG/WebP and rejects non-images', () => {
  assert.equal(trRpt.detectImageMagic(new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0, 0, 0, 0, 0, 0])), 'image/jpeg');
  assert.equal(trRpt.detectImageMagic(new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0])), 'image/png');
  assert.equal(trRpt.detectImageMagic(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])), 'image/webp');
  assert.equal(trRpt.detectImageMagic(new Uint8Array([0x3C, 0x73, 0x76, 0x67, 0x20, 0, 0, 0, 0, 0, 0, 0])), '');
});

await test('computeCompressSize caps long side at 1200px preserving aspect ratio', () => {
  const plain = (o) => JSON.parse(JSON.stringify(o));
  assert.deepEqual(plain(trRpt.computeCompressSize(4000, 3000, 1200)), { width: 1200, height: 900 });
  assert.deepEqual(plain(trRpt.computeCompressSize(2000, 4000, 1200)), { width: 600, height: 1200 });
  assert.deepEqual(plain(trRpt.computeCompressSize(800, 600, 1200)), { width: 800, height: 600 });
});

await test('trainer publish refuses when signed out and contractStart persists safely', async () => {
  const res = await trRpt.publish();
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'signed-out');
  const setDate = trRpt.setStartDate('2026-10-01');
  assert.equal(setDate, '2026-10-01');
  assert.equal(trainer.win.MCT.getMember().calc.contractStart, '2026-10-01');
});

await test('trainer compresses non-image file rejection (bad magic bytes)', async () => {
  const fakeFile = {
    type: 'image/jpeg',
    arrayBuffer: async () => new Uint8Array([0x3C, 0x68, 0x74, 0x6D, 0x6C, 0x3E, 0, 0, 0, 0, 0, 0]).buffer,
  };
  await assert.rejects(() => trRpt.compressImage(fakeFile), /bad-magic/);
});

await test('trainer republish copies preserved photo path to new reportId path', async () => {
  const calls = [];
  const fetchSpy = async (u, init) => {
    calls.push({ url: String(u), method: init.method, body: init.body });
    return { ok: true, status: 200, text: async () => JSON.stringify([{}]) };
  };
  const trAuth = loadAppWindow('trainer.html', {
    fetchImpl: fetchSpy,
    seedLocalStorage: {
      mct_trainer_auth_v1: JSON.stringify({
        access_token: 'mock-jwt',
        refresh_token: 'mock-rt',
        user_id: '77777777-7777-4777-8777-777777777777',
        email: 'power5604@gmail.com',
        expires_at: Date.now() + 3600_000,
      }),
    },
  });
  trAuth.win.MCT.cloud.save('https://mock.supabase.co', 'mock-anon');
  const m = trAuth.win.MCT.getMember();
  const oldPath = `${m.id}/99999999-9999-4999-8999-999999999999/before.jpg`;
  const st = trAuth.win.MCT.report.state();
  st.memberId = m.id;
  st.before = { path: oldPath, blob: null, dataUrl: '', bytes: 0 };
  const pubRes = await trAuth.win.MCT.report.publish();
  assert.equal(pubRes.ok, true, 'Expected signed-in publish to succeed: ' + pubRes.reason);
  const copyCall = calls.find((c) => c.url.includes('/storage/v1/object/copy'));
  assert.ok(copyCall, 'Expected POST /storage/v1/object/copy for preserved photo');
  const copyBody = JSON.parse(copyCall.body);
  assert.equal(copyBody.bucketId, 'pt-reports');
  assert.equal(copyBody.sourceKey, oldPath);
  assert.equal(copyBody.destinationKey, `${m.id}/${pubRes.id}/before.jpg`);
  const rpcCall = calls.find((c) => c.url.includes('/rest/v1/rpc/publish_pt_report'));
  assert.ok(rpcCall, 'Expected atomic publish_pt_report RPC call');
  assert.ok(!calls.some((c) => c.method === 'PATCH' && c.url.includes('/rest/v1/pt_reports')), 'Must not use non-atomic PATCH before INSERT');
});

await test('trainer-en.html matches Korean PR lift names with 0 Korean chars in file', () => {
  const trEn = loadAppWindow('trainer-en.html');
  const p = trEn.win.MCT.report.buildPayload(SYNTHETIC_MEMBER, { mode: 'renewal', today: '2026-12-24' });
  assert.equal(p.prs.length, 3);
  assert.equal(p.prs[0].name, 'Squat');
});

// ---------------------------------------------------------------------------
// 5. Member checkin.html non-interference & demo mode tests
// ---------------------------------------------------------------------------
await test('checkin.html hides #m-report-card completely when no report is published (401)', async () => {
  const ck = loadAppWindow('checkin.html', {
    url: 'https://example.test/checkin.html',
    fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ ok: false, error: 'unauthorized' }) }),
  });
  const card = ck.elMap.get('m-report-card');
  assert.equal(card.hidden, true);
  assert.equal(ck.win.MCT.report.isVisible(), false);
});

await test('checkin.html ?demo=1 shows dummy My Report card and opens fullscreen sheet without API call', async () => {
  let called = false;
  const ck = loadAppWindow('checkin.html', {
    url: 'https://example.test/checkin.html?demo=1',
    fetchImpl: async () => { called = true; throw new Error('Should not call fetch in demo mode'); },
  });
  const res = await ck.win.MCT.report.load();
  assert.equal(res.demo, true);
  assert.equal(called, false);
  assert.equal(ck.win.MCT.report.isVisible(), true);
  assert.equal(ck.win.MCT.report.open(), true);
  assert.equal(ck.elMap.get('m-report-sheet').hidden, false);
  assert.ok(ck.elMap.get('m-report-sheet-body').innerHTML.includes('rpt-shell'));
  ck.win.MCT.report.close();
  assert.equal(ck.elMap.get('m-report-sheet').hidden, true);
});

await test('checkin-en.html renders English demo report cleanly', async () => {
  const ckEn = loadAppWindow('checkin-en.html', {
    url: 'https://example.test/checkin-en.html?demo=1',
    fetchImpl: async () => { throw new Error('Should not call fetch in demo mode'); },
  });
  await ckEn.win.MCT.report.load();
  assert.equal(ckEn.win.MCT.report.isVisible(), true);
  ckEn.win.MCT.report.open();
  const html = ckEn.elMap.get('m-report-sheet-body').innerHTML;
  assert.ok(html.includes('Progress Report'));
  assert.ok(!/[가-힣ㄱ-ㅎㅏ-ㅣ]/.test(html), 'EN report sheet HTML must contain 0 Korean chars');
});

// ---------------------------------------------------------------------------
// 6. Edge Function member-report unit tests (auth, anti-oracle 401, signed URL, rate limit)
// ---------------------------------------------------------------------------
async function loadMemberReportModule() {
  const tsPath = path.join(REPO, 'supabase/functions/member-report/index.ts');
  try {
    return await import(pathToFileURL(tsPath).href);
  } catch (directErr) {
    let sucrase = null;
    try {
      sucrase = await import('sucrase');
    } catch {
      try {
        const req = createRequire(import.meta.url);
        sucrase = req('sucrase');
      } catch {
        sucrase = null;
      }
    }
    const transformFn = sucrase && (typeof sucrase.transform === 'function' ? sucrase.transform : sucrase.default && typeof sucrase.default.transform === 'function' ? sucrase.default.transform : null);
    if (!transformFn) {
      throw new Error(
        `Cannot load ${tsPath} directly (${directErr.message}) and sucrase fallback is unavailable.`
      );
    }
    const src = fs.readFileSync(tsPath, 'utf8');
    const out = transformFn(src, { transforms: ['typescript'] }).code;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mct-report-edge-'));
    const tmpMjs = path.join(tmpDir, 'member-report.mjs');
    try {
      fs.writeFileSync(tmpMjs, out, 'utf8');
      return await import(pathToFileURL(tmpMjs).href);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

let edgeMod = null;
let skippedEdge = 0;
try {
  edgeMod = await loadMemberReportModule();
} catch (e) {
  skippedEdge = 3;
  console.error(`FAIL: Edge Function member-report suite could not run (Skipped: ${skippedEdge}): ${e.message}`);
}

if (edgeMod && typeof edgeMod.handleMemberReportRequest === 'function') {
  const origFetch = globalThis.fetch;
  const origDeno = globalThis.Deno;
  const env = {
    SUPABASE_URL: 'https://mock.supabase.co',
    SUPABASE_ANON_KEY: 'mock-anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'mock-service-secret-key',
  };
  globalThis.Deno = { env: { get: (k) => env[k] || '' } };

  await test('member-report returns unified 401 on wrong token, missing PIN, locked PIN, and unpublished report', async () => {
    const scenarios = [
      { rpc: { ok: false, error: 'not_found' }, rows: [] },
      { rpc: { ok: false, pin_required: true }, rows: [] },
      { rpc: { ok: false, pin_required: true, locked: true }, rows: [] },
      { rpc: { ok: true, profile: { id: 'x' } }, rows: [] },
    ];
    const responses = [];
    for (let i = 0; i < scenarios.length; i++) {
      const sc = scenarios[i];
      globalThis.fetch = async (u) => {
        if (String(u).includes('/rpc/get_member_checkin_profile')) {
          throw new Error('member-report must NOT call rotating get_member_checkin_profile');
        }
        if (String(u).includes('/rpc/verify_member_checkin_auth')) {
          return new Response(JSON.stringify(sc.rpc), { status: 200 });
        }
        return new Response(JSON.stringify(sc.rows), { status: 200 });
      };
      const req = new Request('https://mock.supabase.co/functions/v1/member-report', {
        method: 'POST',
        headers: { 'apikey': 'mock-anon-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: `33333333-3333-4333-8333-33333333330${i}`,
          checkin_token: 'tok-abc',
          pin: '1234',
        }),
      });
      const res = await edgeMod.handleMemberReportRequest(req);
      const body = await res.text();
      responses.push({ status: res.status, body });
    }
    for (const r of responses) {
      assert.equal(r.status, 401);
      assert.equal(r.body, responses[0].body, 'All failure modes must return identical anti-oracle 401 body');
    }
  });

  await test('member-report issues 120s signed URLs and strips forbidden keys on auth success', async () => {
    const cid = '44444444-4444-4444-8444-444444444444';
    const rid = '55555555-5555-4555-8555-555555555555';
    let seenExpires = null;
    globalThis.fetch = async (u, init) => {
      const urlStr = String(u);
      if (urlStr.includes('/rpc/get_member_checkin_profile')) {
        throw new Error('member-report must NOT call rotating get_member_checkin_profile');
      }
      if (urlStr.includes('/rpc/verify_member_checkin_auth')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (urlStr.includes('/rest/v1/pt_reports')) {
        return new Response(JSON.stringify([{
          id: rid,
          client_id: cid,
          mode: 'renewal',
          published: true,
          photo_before_path: `${cid}/${rid}/before.jpg`,
          photo_after_path: `${cid}/bad-cross-path/after.jpg`, // tampered path must NOT be signed!
          payload: {
            mode: 'renewal',
            memberName: '합성회원',
            coachNote: 'LEAK_TEST',
            phone: '010-9999-9999',
            weightStart: 78,
            weightEnd: 72,
          },
        }]), { status: 200 });
      }
      if (urlStr.includes('/storage/v1/object/sign/pt-reports/')) {
        seenExpires = JSON.parse(init.body).expiresIn;
        return new Response(JSON.stringify({ signedURL: '/object/sign/pt-reports/signed-ok?token=abc' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };
    const req = new Request('https://mock.supabase.co/functions/v1/member-report', {
      method: 'POST',
      headers: { 'apikey': 'mock-anon-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: cid, checkin_token: 'tok-ok', pin: '1234' }),
    });
    const res = await edgeMod.handleMemberReportRequest(req);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(seenExpires, 120);
    assert.equal(data.report.expiresIn, 120);
    assert.ok(data.report.photoBeforeUrl.includes('signed-ok'));
    assert.equal(data.report.photoAfterUrl, null, 'Tampered cross-report photo path must not be signed');
    assert.equal(data.report.payload.coachNote, undefined);
    assert.equal(data.report.payload.phone, undefined);
    assert.ok(!JSON.stringify(data).includes('mock-service-secret-key'));
  });

  await test('member-report enforces 10 req/min rate limit per member', async () => {
    const cid = '66666666-6666-4666-8666-666666666666';
    globalThis.fetch = async () => new Response(JSON.stringify({ ok: false, error: 'not_found' }), { status: 200 });
    let lastStatus = 0;
    for (let i = 0; i < 11; i++) {
      const req = new Request('https://mock.supabase.co/functions/v1/member-report', {
        method: 'POST',
        headers: { 'apikey': 'mock-anon-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: cid, checkin_token: 'tok', pin: '0000' }),
      });
      lastStatus = (await edgeMod.handleMemberReportRequest(req)).status;
    }
    assert.equal(lastStatus, 429);
  });

  globalThis.fetch = origFetch;
  if (origDeno === undefined) delete globalThis.Deno; else globalThis.Deno = origDeno;
}

if (skippedEdge > 0) {
  console.log(`\n[test_report.mjs] Passed: ${passed}, Failed: ${failed}, Skipped: ${skippedEdge}`);
  process.exit(1);
}
if (!edgeMod || typeof edgeMod.handleMemberReportRequest !== 'function') {
  console.error('FAIL: member-report module did not export handleMemberReportRequest');
  console.log(`\n[test_report.mjs] Passed: ${passed}, Failed: ${failed + 1}`);
  process.exit(1);
}
console.log(`\n[test_report.mjs] Passed: ${passed}, Failed: ${failed}`);
if (failed > 0) process.exit(1);
