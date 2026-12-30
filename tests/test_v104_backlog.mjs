import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const read = (f) => fs.readFileSync(path.join(REPO, f), 'utf8');
const readBuf = (f) => fs.readFileSync(path.join(REPO, f));

const pt = read('pt.html');
const otCheck = read('ot-check.html');
const trainer = read('trainer.html');
const index = read('index.html');
const trainerEn = read('trainer-en.html');
const checkin = read('checkin.html');
const checkinEn = read('checkin-en.html');

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL: ${name}\n  ${err && err.stack ? err.stack : err}`);
  }
}

function inlineStyle(src) {
  const m = src.match(/<style>([\s\S]*?)<\/style>/);
  assert.ok(m, '<style> block not found');
  return m[1];
}

function extractInlineScript(src) {
  const scripts = [...src.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length > 0, 'no <script> found');
  return scripts[scripts.length - 1][1];
}

function createMinimalDom(extraIds = []) {
  const byId = new Map();
  const makeClassList = (el) => {
    const s = new Set();
    return {
      add: (...cs) => cs.forEach((c) => { if (c) s.add(c); }),
      remove: (...cs) => cs.forEach((c) => s.delete(c)),
      toggle: (c, f) => { const next = f === undefined ? !s.has(c) : !!f; if (next) s.add(c); else s.delete(c); return next; },
      contains: (c) => s.has(c),
    };
  };
  const makeEl = (tag, id = '') => {
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      id,
      _attrs: {},
      _listeners: new Map(),
      children: [],
      parentNode: null,
      style: {},
      hidden: false,
      disabled: false,
      value: '',
      _text: '',
      _html: '',
      classList: null,
      contains: () => false,
      focus() { domFocusLog.push(this); },
      setAttribute(k, v) { this._attrs[k] = String(v); if (k === 'id') { this.id = String(v); byId.set(this.id, this); } },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null; },
      removeAttribute(k) { delete this._attrs[k]; },
      appendChild(ch) { if (ch) { ch.parentNode = this; this.children.push(ch); if (ch.id) byId.set(ch.id, ch); } return ch; },
      removeChild(ch) { const i = this.children.indexOf(ch); if (i >= 0) this.children.splice(i, 1); return ch; },
      addEventListener(t, fn) { if (!this._listeners.has(t)) this._listeners.set(t, []); this._listeners.get(t).push(fn); },
      dispatchEvent(ev) {
        const t = typeof ev === 'string' ? ev : ev.type;
        (this._listeners.get(t) || []).forEach((fn) => fn.call(this, { type: t, target: this, preventDefault() {}, stopPropagation() {} }));
        return true;
      },
      click() { this.dispatchEvent('click'); },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const out = [];
        const match = (n) => {
          const m = /^\[([^\]=]+)(?:="([^"]*)")?\]$/.exec(sel.trim());
          if (m) {
            const got = n.getAttribute(m[1]);
            return m[2] === undefined ? got !== null : got === m[2];
          }
          if (sel.startsWith('#')) return n.id === sel.slice(1);
          if (sel.startsWith('.')) return n.classList.contains(sel.slice(1));
          return false;
        };
        const walk = (n) => {
          for (const ch of n.children || []) {
            if (match(ch)) out.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return out;
      },
    };
    el.classList = makeClassList(el);
    Object.defineProperty(el, 'className', {
      get: () => el._attrs.class || '',
      set: (v) => { el._attrs.class = String(v || ''); },
    });
    Object.defineProperty(el, 'textContent', {
      get: () => (el.children.length ? el.children.map((c) => c.textContent).join('') : el._text),
      set: (v) => { el.children = []; el._text = String(v === null || v === undefined ? '' : v); },
    });
    Object.defineProperty(el, 'innerHTML', {
      get: () => el._html,
      set: (v) => { el._html = String(v || ''); if (!v) { el.children = []; el._text = ''; } },
    });
    if (id) byId.set(id, el);
    return el;
  };
  const body = makeEl('body');
  extraIds.forEach((id) => body.appendChild(makeEl('div', id)));
  const store = new Map();
  let prints = 0;
  const opened = [];
  const domFocusLog = [];
  const doc = {
    readyState: 'complete',
    body,
    activeElement: null,
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => makeEl(tag),
    createTextNode: (t) => { const n = makeEl('#text'); n._text = String(t || ''); return n; },
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    querySelector: (sel) => body.querySelector(sel),
    addEventListener() {},
  };
  const win = {
    document: doc,
    location: { search: '', href: 'http://localhost/' },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    navigator: { userAgent: 'Mozilla/5.0 Chrome/130' },
    scrollTo() {},
    open(u) { opened.push(u); return null; },
    print() { prints++; },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener() {},
    fetch: () => Promise.reject(new Error('offline test')),
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    Blob,
    crypto: { randomUUID: () => '00000000-0000-4000-8000-000000000001' },
  };
  win.window = win;
  return {
    win, doc, byId, getPrints: () => prints, opened, focusLog: domFocusLog,
    evalScript(src, filename) {
      const ctx = vm.createContext({
        window: win, document: doc, localStorage: win.localStorage, navigator: win.navigator,
        location: win.location, fetch: win.fetch, URL: win.URL, URLSearchParams, Blob, crypto: win.crypto,
        Math, Date, Number, String, Boolean, Array, Object, RegExp, JSON, Error, Promise,
        parseInt, parseFloat, isFinite, encodeURIComponent, decodeURIComponent,
        setTimeout, clearTimeout, console, atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
      });
      vm.runInContext(extractInlineScript(src), ctx, { filename });
      return win.MCT;
    },
  };
}

await check('1. tactile buttons & typography: pt.html (scoped body.page-pt) and ot-check.html satisfy V1.04 rules', () => {
  assert.match(pt, /<body\s+class="page-pt">/);
  const ptStyle = inlineStyle(pt);
  for (const token of ['0 4px 0 #0f7a37', 'translateY(3px)', '70ms', '0 3px 0', 'inset 0 2px 3px', 'min-height: 44px', 'min-height: 54px', 'font-size: 15px', 'font-size: 13px', 'body.page-pt']) {
    assert.ok(ptStyle.includes(token), `pt.html style missing ${token}`);
  }
  const otStyle = inlineStyle(otCheck);
  for (const token of ['font-size: 18px', 'clamp(23px, 5.8vw, 26px)', '0 4px 0 #0f7a37', 'translateY(3px)', '70ms', '0 3px 0', 'inset 0 2px 3px']) {
    assert.ok(otStyle.includes(token), `ot-check.html style missing ${token}`);
  }
});

await check('2. OT reservation accordion: default all collapsed, aria-expanded/aria-controls, toggle/one-open/re-click, per-row actions', () => {
  for (const [name, src] of [['trainer.html', trainer], ['index.html', index], ['trainer-en.html', trainerEn]]) {
    assert.ok(src.includes('id="t-ot-list"'), `${name} missing #t-ot-list`);
    assert.ok(src.includes("head.setAttribute('aria-expanded'"), `${name} missing aria-expanded`);
    assert.ok(src.includes("head.setAttribute('aria-controls'"), `${name} missing aria-controls`);
    assert.ok(src.includes("return 'ot-panel-'"), `${name} missing ot-panel-* id`);
    assert.ok(!src.includes('otState.activeId = otState.list.length ? otState.list[0].id'), `${name} must not auto-open first inquiry`);
    assert.ok(!src.includes('id="t-ot-pills"'), `${name} legacy #t-ot-pills must be replaced`);
  }

  const dom = createMinimalDom(['t-ot-list', 't-ot-status', 't-ot-new-count', 't-switch-members', 't-switch-ot', 't-switch-setup', 't-ot-refresh']);
  const mct = dom.evalScript(trainer, 'trainer.html');
  const st = mct.ot.state();
  st.list = [
    { id: 'inq-a', name: '홍길동', phone: '010-1111-2222', sex: 'm', height: 175, weight: 74, goal: 'diet', preferred_days: '12/31', preferred_time: 'weekday_evening', memo: 'm1', status: 'new', created_at: '2026-12-30' },
    { id: 'inq-b', name: '김영희', phone: '010-3333-4444', sex: 'f', height: 162, weight: 56, goal: 'posture', preferred_days: '평일 오후', memo: 'm2', status: 'contacted', created_at: '2026-12-29' },
    { id: 'inq-c', name: '박철수', phone: '010-5555-6666', sex: 'm', height: 180, weight: 82, goal: 'strength', memo: 'm3', status: 'new', created_at: '2026-12-28' },
  ];
  st.loaded = true;
  st.activeId = '';
  mct.ot.render();

  const listEl = dom.byId.get('t-ot-list');
  const panels = listEl.querySelectorAll('[data-ot-panel]');
  const toggles = listEl.querySelectorAll('[data-ot-toggle]');
  assert.equal(panels.length, 3);
  assert.equal(toggles.length, 3);
  for (const p of panels) assert.equal(p.hidden, true, 'all panels must start hidden');
  for (const t of toggles) {
    assert.equal(t.getAttribute('aria-expanded'), 'false');
    const cid = t.getAttribute('aria-controls');
    assert.ok(dom.byId.get(cid), `aria-controls target ${cid} missing`);
  }

  // Click row B -> opens B only
  toggles[1].click();
  let panelsAfter = listEl.querySelectorAll('[data-ot-panel]');
  let togglesAfter = listEl.querySelectorAll('[data-ot-toggle]');
  assert.equal(panelsAfter[0].hidden, true);
  assert.equal(panelsAfter[1].hidden, false);
  assert.equal(panelsAfter[2].hidden, true);
  assert.equal(togglesAfter[1].getAttribute('aria-expanded'), 'true');

  // Verify actions inside B bind to inq-b
  const sessLink = panelsAfter[1].querySelector('[data-ot-act="session"]');
  assert.equal(sessLink.getAttribute('href'), 'ot-session.html?inq=inq-b');
  const calBtn = panelsAfter[1].querySelector('[data-ot-act="cal"]');
  assert.ok(calBtn.getAttribute('data-url').includes('calendar.google.com'));
  calBtn.click();
  assert.equal(dom.opened.length, 1);
  assert.ok(dom.opened[0].includes('calendar.google.com'));

  // Delete arming works strictly on inq-b
  const delBtn = panelsAfter[1].querySelector('[data-ot-act="delete"]');
  delBtn.click();
  assert.equal(delBtn.getAttribute('data-armed'), '1');

  // Keyboard focus is restored on row B after toggleDone re-renders
  const doneBtn = panelsAfter[1].querySelector('[data-ot-act="done"]');
  dom.doc.activeElement = doneBtn;
  dom.focusLog.length = 0;
  mct.ot.toggleDone('inq-b');
  assert.ok(dom.focusLog.length > 0, 'focus must be restored after OT status patch re-render');
  const lastFocused = dom.focusLog[dom.focusLog.length - 1];
  assert.equal(lastFocused.getAttribute('data-ot-id'), 'inq-b');
  assert.equal(lastFocused.getAttribute('data-ot-act'), 'done');

  // Click row C -> closes B, opens C
  togglesAfter[2].click();
  panelsAfter = listEl.querySelectorAll('[data-ot-panel]');
  assert.equal(panelsAfter[1].hidden, true);
  assert.equal(panelsAfter[2].hidden, false);

  // Re-click row C -> closes C
  listEl.querySelectorAll('[data-ot-toggle]')[2].click();
  panelsAfter = listEl.querySelectorAll('[data-ot-panel]');
  assert.equal(panelsAfter[2].hidden, true);
});

await check('3. report naming unification: 졸업 리포트 = 0, 성과 리포트 present, 졸업 응원 kept; EN Progress Report & 0 Korean', () => {
  for (const [name, src] of [['trainer.html', trainer], ['index.html', index], ['checkin.html', checkin]]) {
    assert.ok(!src.includes('졸업 리포트'), `${name} must not contain 졸업 리포트`);
    assert.ok(src.includes('성과 리포트'), `${name} must contain 성과 리포트`);
  }
  assert.ok(trainer.includes('졸업 응원'), 'trainer.html must keep 졸업 응원 mode label');
  assert.ok(index.includes('졸업 응원'), 'index.html must keep 졸업 응원 mode label');

  for (const [name, src] of [['trainer-en.html', trainerEn], ['checkin-en.html', checkinEn]]) {
    assert.ok(!src.includes('Graduation Report'), `${name} must not contain Graduation Report`);
    assert.ok(src.includes('Progress Report'), `${name} must contain Progress Report`);
  }
  // Check newly added EN UI snippets contain zero Korean characters
  for (const snippet of [
    trainerEn.match(/id="t-report-print-card"[\s\S]*?<\/div>\s*<\/div>/)[0],
    trainerEn.match(/titleGraduation:[^\n]+/)[0],
    checkinEn.match(/titleGraduation:[^\n]+/)[0],
    checkinEn.match(/id="m-report-pdf-btn"[^\n]+/)[0],
  ]) {
    assert.ok(!/[가-힣]/.test(snippet), `Korean found in EN snippet: ${snippet}`);
  }
});

await check('4. report PDF print: buttons, placement after coach card, synchronous window.print 1x, A4 @media print, zero PDF libs', () => {
  for (const [name, src] of [['trainer.html', trainer], ['index.html', index], ['trainer-en.html', trainerEn]]) {
    assert.ok(src.includes('id="t-report-print-btn"'), `${name} missing #t-report-print-btn`);
    assert.ok(src.includes('id="t-report-pdf-btn"'), `${name} missing #t-report-pdf-btn`);
    assert.ok(src.includes('printPdf: rptPrintPdf'), `${name} missing printPdf hook`);
    assert.ok(src.includes('PDF') && (src.includes('📄 PDF로 저장') || src.includes('📄 Save as PDF')), `${name} missing PDF button label`);
    const coachIdx = src.indexOf('id="t-coach-card"');
    const printIdx = src.indexOf('id="t-report-print-card"');
    assert.ok(coachIdx > 0 && printIdx > coachIdx, `${name} print card must appear after #t-coach-card`);
    assert.ok(!/jsPDF|html2pdf|html2canvas|pdf-lib/i.test(src), `${name} must not include PDF libraries`);
    const st = inlineStyle(src);
    assert.match(st, /@page\s*\{\s*size:\s*A4\s+portrait;/);
    const pb = st.slice(st.indexOf('@media print'));
    for (const sel of ['header', 'nav', '.tabs', 'button', '.page-version', '.rpt-shell', 'break-inside: avoid', '#ffffff !important']) {
      assert.ok(pb.includes(sel), `${name} @media print missing ${sel}`);
    }
    assert.ok(!pb.includes('transform: scale'), `${name} @media print must not use transform: scale`);
  }

  for (const [name, src] of [['checkin.html', checkin], ['checkin-en.html', checkinEn]]) {
    assert.ok(src.includes('id="m-report-pdf-btn"'), `${name} missing #m-report-pdf-btn`);
    assert.ok(src.includes('printPdf: mRptPrintPdf'), `${name} missing printPdf hook`);
    assert.ok(!/jsPDF|html2pdf|html2canvas|pdf-lib/i.test(src), `${name} must not include PDF libraries`);
    const st = inlineStyle(src);
    assert.match(st, /@page\s*\{\s*size:\s*A4\s+portrait;/);
    const pb = st.slice(st.indexOf('@media print'));
    for (const sel of ['header', 'button', '.page-version', '.m-report-sheet-bar', '.rpt-shell', 'break-inside: avoid', '#ffffff !important']) {
      assert.ok(pb.includes(sel), `${name} @media print missing ${sel}`);
    }
  }

  // Runtime window.print() 1x check on trainer + cross-member photo reset guard
  const td = createMinimalDom(['t-report-preview', 't-report-modal', 't-report-start', 't-perf-report-badge']);
  const tr = td.evalScript(trainer, 'trainer.html');
  const rptSt = tr.report.state();
  rptSt.memberId = 'other-member-id';
  rptSt.before = { dataUrl: 'data:image/png;base64,LEAK_SENTINEL', path: 'other/before.jpg', bytes: 100 };
  rptSt.after = { dataUrl: 'data:image/png;base64,LEAK_SENTINEL_2', path: 'other/after.jpg', bytes: 100 };
  assert.equal(tr.report.printPdf(), true);
  assert.equal(td.getPrints(), 1);
  assert.equal(rptSt.memberId, tr.getMember().id);
  assert.equal(rptSt.before, null, 'previous member before photo must be cleared before printing');
  assert.equal(rptSt.after, null, 'previous member after photo must be cleared before printing');
  assert.ok(td.byId.get('t-report-preview').innerHTML.includes('rpt-shell'));
  assert.ok(!td.byId.get('t-report-preview').innerHTML.includes('LEAK_SENTINEL'), 'previous member photo must never appear in report preview');

  // Runtime window.print() 1x check on checkin?demo=1
  const cd = createMinimalDom(['m-report-sheet', 'm-report-sheet-body', 'm-report-pdf-btn', 'm-report-card']);
  cd.win.location.search = '?demo=1';
  const ch = cd.evalScript(checkin, 'checkin.html');
  ch.report.load();
  assert.equal(ch.report.printPdf(), true);
  assert.equal(cd.getPrints(), 1);
  assert.ok(cd.byId.get('m-report-sheet-body').innerHTML.includes('rpt-shell'));
  assert.equal(cd.byId.get('m-report-pdf-btn').hidden, false);
});

await check('5. V1.04 version footer present on all 7 pages and hidden in @media print', () => {
  for (const [name, src] of [
    ['pt.html', pt], ['ot-check.html', otCheck],
    ['trainer.html', trainer], ['index.html', index], ['trainer-en.html', trainerEn],
    ['checkin.html', checkin], ['checkin-en.html', checkinEn],
  ]) {
    assert.ok(src.includes('class="page-version">MCT PRO · V1.04<'), `${name} missing V1.04 footer`);
    const st = inlineStyle(src);
    const pb = st.slice(st.indexOf('@media print'));
    assert.ok(pb.includes('.page-version') && pb.includes('display: none !important'), `${name} must hide .page-version in print`);
  }
});

await check('6. regression: index.html === trainer.html byte-for-byte identical', () => {
  assert.ok(readBuf('trainer.html').equals(readBuf('index.html')), 'index.html must match trainer.html byte-for-byte');
});

console.log(`\n[test_v104_backlog.mjs] Passed: ${passed}, Failed: ${failed}`);
if (failed > 0) process.exit(1);
