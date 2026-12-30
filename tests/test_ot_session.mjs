import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const html = fs.readFileSync(path.join(REPO, 'ot-session.html'), 'utf8');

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

function extractInlineScript(src) {
  const m = src.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(m, 'inline <script> block not found');
  return m[1];
}

function extractStyle(src) {
  const m = src.match(/<style>([\s\S]*?)<\/style>/);
  assert.ok(m, 'inline <style> block not found');
  return m[1];
}

function extractFnBody(src, fnName) {
  const start = src.indexOf(`function ${fnName}(`);
  assert.ok(start >= 0, `function ${fnName} not found`);
  let depth = 0;
  let openIdx = src.indexOf('{', start);
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unclosed function ${fnName}`);
}

// Minimal DOM harness for running ot-session.html inline JS in node:vm
function createHarness(opts = {}) {
  const elementsById = new Map();
  const allElements = [];
  const winListeners = new Map();
  const docListeners = new Map();

  const stats = {
    downloads: [],
    shares: [],
    prints: 0,
    createdUrls: [],
    revokedUrls: [],
    canvasCreated: [],
    storageWrites: 0,
    fetchCalls: 0,
    order: [],
    toasts: [],
  };

  let canvasMode = opts.canvasMode || 'ok'; // ok | no-context | toblob-null-fail-dataurl | empty-blob | fail-2x-only | throw-canvas
  let urlSeq = 0;
  let userAgent = opts.userAgent || 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36';
  let platform = opts.platform || 'MacIntel';
  let maxTouchPoints = opts.maxTouchPoints || 0;
  let anchorSupportsDownload = opts.anchorSupportsDownload !== false;
  let shareBehavior = opts.shareBehavior || null; // null (unsupported) | 'ok' | 'abort' | 'not-allowed' | 'error'

  function makeClassList(el) {
    const set = new Set();
    const syncFromAttr = (val) => {
      set.clear();
      String(val || '').split(/\s+/).filter(Boolean).forEach((c) => set.add(c));
    };
    const syncToAttr = () => {
      el._attrs.class = Array.from(set).join(' ');
    };
    return {
      _syncFromAttr: syncFromAttr,
      add(...cs) { cs.forEach((c) => { if (c) set.add(c); }); syncToAttr(); },
      remove(...cs) { cs.forEach((c) => set.delete(c)); syncToAttr(); },
      toggle(c, force) {
        const has = set.has(c);
        const next = force === undefined ? !has : !!force;
        if (next) set.add(c); else set.delete(c);
        syncToAttr();
        return next;
      },
      contains(c) { return set.has(c); },
    };
  }

  function makeEl(tag, id = '') {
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
      _innerHTML: '',
      type: '',
      name: '',
      href: '',
      src: '',
      alt: '',
      width: 0,
      height: 0,
      maxLength: 0,
      rel: '',
      classList: null,
      dataset: {},
      contains() { return false; },
      focus() {},
      select() {},
      getBoundingClientRect() { return { left: 0, top: 0, width: 200, height: 266.67, right: 200, bottom: 266.67 }; },
      setPointerCapture() {},
      setAttribute(k, v) {
        this._attrs[k] = String(v);
        if (k === 'id') { this.id = String(v); elementsById.set(this.id, this); }
        if (k === 'class') this.classList._syncFromAttr(v);
        if (k === 'src') this.src = String(v);
      },
      getAttribute(k) {
        if (k === 'src' && this.src) return this.src;
        return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null;
      },
      removeAttribute(k) {
        delete this._attrs[k];
        if (k === 'src') this.src = '';
      },
      appendChild(child) {
        if (!child) return child;
        child.parentNode = this;
        this.children.push(child);
        if (child.id) elementsById.set(child.id, child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) this.children.splice(idx, 1);
        if (child) child.parentNode = null;
        return child;
      },
      addEventListener(type, fn) {
        if (!this._listeners.has(type)) this._listeners.set(type, []);
        this._listeners.get(type).push(fn);
      },
      dispatchEvent(ev) {
        const type = typeof ev === 'string' ? ev : ev.type;
        const eventObj = typeof ev === 'string' ? { type, target: this, preventDefault() {}, stopPropagation() {} } : { target: this, preventDefault() {}, stopPropagation() {}, ...ev };
        const list = this._listeners.get(type) || [];
        list.forEach((fn) => fn.call(this, eventObj));
        return true;
      },
      click() {
        if (this.tagName === 'A' && this._attrs.download !== undefined || (this.tagName === 'A' && this.download)) {
          stats.downloads.push({ href: this.href, download: this.download });
          stats.order.push('download');
        }
        this.dispatchEvent({ type: 'click' });
      },
      querySelector(sel) {
        return queryAll(this, sel)[0] || null;
      },
      querySelectorAll(sel) {
        return queryAll(this, sel);
      },
    };
    el.classList = makeClassList(el);
    Object.defineProperty(el, 'className', {
      get() { return el._attrs.class || ''; },
      set(v) { el._attrs.class = String(v || ''); el.classList._syncFromAttr(v); },
    });
    Object.defineProperty(el, 'textContent', {
      get() {
        if (el.children.length === 0) return el._text;
        return el.children.map((c) => c.textContent).join('');
      },
      set(v) {
        el.children = [];
        el._text = String(v === null || v === undefined ? '' : v);
        if (el.id === 'toast' && el._text) stats.toasts.push(el._text);
      },
    });
    Object.defineProperty(el, 'innerHTML', {
      get() { return el._innerHTML; },
      set(v) {
        el._innerHTML = String(v || '');
        if (!v) { el.children = []; el._text = ''; }
      },
    });
    if (anchorSupportsDownload && el.tagName === 'A') {
      el.download = '';
    }
    if (id) elementsById.set(id, el);
    allElements.push(el);
    return el;
  }

  function matchesSimple(el, sel) {
    if (!sel) return false;
    let rest = sel.trim();
    const idMatch = rest.match(/#([a-zA-Z0-9_-]+)/);
    if (idMatch) {
      if (el.id !== idMatch[1]) return false;
      rest = rest.replace(idMatch[0], '');
    }
    const attrMatches = [...rest.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)];
    for (const m of attrMatches) {
      const k = m[1];
      const v = m[2];
      const got = el.getAttribute(k);
      if (v === undefined) { if (got === null) return false; }
      else if (got !== v) return false;
      rest = rest.replace(m[0], '');
    }
    const clsMatches = [...rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)];
    for (const m of clsMatches) {
      if (!el.classList.contains(m[1])) return false;
      rest = rest.replace(m[0], '');
    }
    const tag = rest.trim();
    if (tag && el.tagName !== tag.toUpperCase()) return false;
    return true;
  }

  function queryAll(root, selector) {
    const out = [];
    const visit = (node) => {
      for (const ch of node.children || []) {
        if (matchesSimple(ch, selector)) out.push(ch);
        visit(ch);
      }
    };
    visit(root);
    return out;
  }

  function makeFakeCanvas() {
    const cv = makeEl('canvas');
    cv.width = 0;
    cv.height = 0;
    stats.canvasCreated.push(cv);
    cv.getContext = () => {
      if (canvasMode === 'no-context') return null;
      return {
        font: '',
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        textAlign: 'left',
        textBaseline: 'top',
        save() {},
        restore() {},
        scale() {},
        beginPath() {},
        closePath() {},
        moveTo() {},
        lineTo() {},
        arc() {},
        arcTo() {},
        rect() {},
        clip() {},
        fill() {},
        stroke() {},
        fillRect() {},
        strokeRect() {},
        fillText() {},
        drawImage() {},
        setLineDash() {},
        createLinearGradient() { return { addColorStop() {} }; },
        measureText(s) { return { width: String(s || '').length * 8 }; },
      };
    };
    cv.toBlob = (cb) => {
      if (canvasMode === 'throw-canvas') throw new Error('boom-toblob');
      if (canvasMode === 'toblob-null-fail-dataurl') { cb(null); return; }
      if (canvasMode === 'empty-blob') { cb(new Blob([], { type: 'image/png' })); return; }
      if (canvasMode === 'fail-2x-only' && cv.width > 1000) { cb(null); return; }
      cb(new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 3])], { type: 'image/png' }));
    };
    cv.toDataURL = () => {
      if (canvasMode === 'toblob-null-fail-dataurl') throw new Error('dataurl-failed');
      if (canvasMode === 'fail-2x-only' && cv.width > 1000) throw new Error('dataurl-2x-failed');
      if (canvasMode === 'empty-blob') return '';
      return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ioAAAAASUVORK5CYII=';
    };
    return cv;
  }

  const body = makeEl('body');
  const ids = [
    'auth-chip', 'to-trainer', 'privacy-strip', 'stepbar', 'step-btn-1', 'step-btn-2', 'step-btn-3',
    'inquiry-banner', 'inq-badge', 'step-1', 'ot-name', 'ot-phone', 'sex-m', 'sex-f',
    'ot-age', 'ot-height', 'ot-weight', 'goal-diet', 'goal-muscle', 'goal-posture', 'goal-bodyprofile',
    'calc-card', 'calc-target', 'calc-pro', 'calc-carb', 'calc-fat', 'calc-detail', 'to-step-2',
    'step-2', 'all-good', 'check-list', 'photo-section', 'guide-panel-toggle', 'photo-groups', 'guide-panel',
    'coach-note', 'oneliner-card', 'ot-oneliner', 'to-step-1', 'to-step-3',
    'step-3', 'diag-card', 'diag-date', 'diag-name', 'diag-goal', 'diag-meta', 'diag-kcal',
    'diag-pro', 'diag-carb', 'diag-fat', 'diag-status', 'prio-chips', 'prio-list', 'prio-empty',
    'diag-photos-wrap', 'diag-photos', 'diag-memo-wrap', 'diag-memo', 'diag-oneliner-wrap', 'diag-oneliner',
    'convert-result', 'copy-summary', 'save-image-btn', 'save-photo-btn', 'print-pdf-btn',
    'share-fallback', 'share-fallback-msg', 'share-sheet-btn', 'save-file-btn',
    'convert-btn', 'convert-state', 'convert-note', 'step3-back',
    'preview-sheet', 'preview-sheet-title', 'preview-sheet-msg', 'preview-sheet-sub',
    'preview-img-wrap', 'preview-sheet-img', 'preview-retry-btn', 'preview-share-btn', 'preview-close-btn',
    'toast',
  ];
  ids.forEach((id) => {
    const tag = id.includes('note') || id === 'ot-oneliner' ? 'textarea' :
      (id.includes('btn') || id === 'all-good' || id === 'to-step-1' || id === 'to-step-2' || id === 'to-step-3' || id === 'step3-back' || id === 'copy-summary' ? 'button' :
        (id === 'preview-sheet-img' ? 'img' : (id.startsWith('ot-') ? 'input' : 'div')));
    const e = makeEl(tag, id);
    if (['step-2', 'step-3', 'guide-panel', 'diag-photos-wrap', 'diag-memo-wrap', 'diag-oneliner-wrap', 'preview-sheet', 'preview-share-btn', 'share-fallback', 'convert-result', 'convert-note', 'inq-badge', 'inquiry-banner', 'toast'].includes(id)) {
      e.hidden = true;
    }
    body.appendChild(e);
  });

  const document = {
    readyState: 'complete',
    body,
    getElementById(id) { return elementsById.get(id) || null; },
    createElement(tag) {
      if (String(tag).toLowerCase() === 'canvas') return makeFakeCanvas();
      return makeEl(tag);
    },
    createTextNode(t) {
      const n = makeEl('#text');
      n._text = String(t || '');
      return n;
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    execCommand() { return true; },
  };

  const navigator = {
    get userAgent() { return userAgent; },
    get platform() { return platform; },
    get maxTouchPoints() { return maxTouchPoints; },
    clipboard: { writeText: () => Promise.resolve() },
    canShare(data) {
      return !!(shareBehavior && data && Array.isArray(data.files) && data.files.length > 0);
    },
    share(data) {
      stats.shares.push(data);
      stats.order.push('share');
      if (shareBehavior === 'ok') return Promise.resolve();
      if (shareBehavior === 'abort') {
        const err = new Error('cancelled');
        err.name = 'AbortError';
        return Promise.reject(err);
      }
      if (shareBehavior === 'not-allowed') {
        const err = new Error('not allowed');
        err.name = 'NotAllowedError';
        return Promise.reject(err);
      }
      const err = new Error('share failed');
      err.name = 'UnknownError';
      return Promise.reject(err);
    },
  };

  const localStorageMap = new Map();
  const localStorage = {
    getItem(k) { return localStorageMap.has(k) ? localStorageMap.get(k) : null; },
    setItem(k, v) { stats.storageWrites++; localStorageMap.set(k, String(v)); },
    removeItem(k) { stats.storageWrites++; localStorageMap.delete(k); },
  };

  class FakeImage {
    constructor() { this.naturalWidth = 1080; this.naturalHeight = 1920; this.width = 1080; this.height = 1920; this._src = ''; }
    set src(v) {
      this._src = v;
      if (typeof this.onload === 'function') queueMicrotask(() => this.onload());
    }
    get src() { return this._src; }
  }

  let pendingFileReads = [];
  class FakeFileReader {
    readAsDataURL(blob) {
      this.result = blob && blob.size > 0 ? 'data:image/png;base64,AAAA' : '';
      const run = () => { if (typeof this.onload === 'function') this.onload(); };
      if (opts.deferFileReader) pendingFileReads.push(run);
      else queueMicrotask(run);
    }
  }

  const URLObj = {
    createObjectURL(blob) {
      const u = `blob:test/${++urlSeq}:${blob ? blob.size : 0}`;
      stats.createdUrls.push(u);
      return u;
    },
    revokeObjectURL(u) {
      stats.revokedUrls.push(u);
    },
  };

  const windowObj = {
    document,
    navigator,
    localStorage,
    URL: URLObj,
    Image: FakeImage,
    FileReader: FakeFileReader,
    Blob,
    File: typeof File === 'function' ? File : undefined,
    location: { search: '' },
    scrollTo() {},
    print() { stats.prints++; stats.order.push('print'); },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      const list = winListeners.get(ev.type) || [];
      list.forEach((fn) => fn(ev));
    },
    fetch() { stats.fetchCalls++; return Promise.reject(new Error('network disabled in test')); },
  };
  windowObj.window = windowObj;

  const ctx = vm.createContext({
    window: windowObj,
    document,
    navigator,
    localStorage,
    URL: URLObj,
    Image: FakeImage,
    FileReader: FakeFileReader,
    Blob,
    File: windowObj.File,
    Uint8Array,
    ArrayBuffer,
    Math,
    Date,
    Number,
    String,
    Boolean,
    Array,
    Object,
    RegExp,
    JSON,
    Error,
    Promise,
    parseInt,
    parseFloat,
    isFinite,
    encodeURIComponent,
    decodeURIComponent,
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    setTimeout,
    clearTimeout,
    console,
    fetch: windowObj.fetch,
    location: windowObj.location,
  });

  vm.runInContext(extractInlineScript(html), ctx, { filename: 'ot-session.html' });

  const seed = () => {
    elementsById.get('ot-name').value = '홍길동';
    elementsById.get('ot-age').value = '29';
    elementsById.get('ot-height').value = '175';
    elementsById.get('ot-weight').value = '72';
    windowObj.MCT_OT.setSex('m');
    windowObj.MCT_OT.setGoal('posture');
    windowObj.MCT_OT.setStatus('neck', 'warn');
    windowObj.MCT_OT.setStatus('shoulder', 'bad');
    windowObj.MCT_OT.setStatus('thoracic', 'good');
    windowObj.MCT_OT.setStatus('pelvis', 'warn');
    windowObj.MCT_OT.setStatus('ankle', 'good');
    windowObj.MCT_OT.next1();
    windowObj.MCT_OT.next3();
  };

  return {
    window: windowObj,
    api: windowObj.MCT_OT,
    document,
    el: (id) => elementsById.get(id) || null,
    stats,
    seed,
    flushFileReads() { const list = pendingFileReads.splice(0); list.forEach((fn) => fn()); },
    pendingFileReadCount() { return pendingFileReads.length; },
    setEnv(next) {
      if (next.userAgent !== undefined) userAgent = next.userAgent;
      if (next.platform !== undefined) platform = next.platform;
      if (next.maxTouchPoints !== undefined) maxTouchPoints = next.maxTouchPoints;
      if (next.shareBehavior !== undefined) shareBehavior = next.shareBehavior;
      if (next.canvasMode !== undefined) canvasMode = next.canvasMode;
    },
  };
}

const SYNTH_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ioAAAAASUVORK5CYII=';
const IOS_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
const KAKAO_UA = 'Mozilla/5.0 (Linux; Android 14; SM-S921N) AppleWebKit/537.36 Mobile Safari/537.36 KAKAOTALK 11.0.0';

const style = extractStyle(html);
const script = extractInlineScript(html);

await check('1. static CSS/JS: OHSA 3:4 portrait tiles, object-fit contain, no cover crop Math.max in paintImgOp', () => {
  assert.match(style, /\.photo-slot\[data-group="ohsa"\]\s*\{\s*aspect-ratio:\s*3\s*\/\s*4;/);
  assert.ok(!/\.photo-slot\[data-group="ohsa"\]\s*\{\s*aspect-ratio:\s*4\s*\/\s*3;/.test(style));
  assert.match(style, /\.diag-photo-grid\.cols-2\s+\.diag-photo\s*\{\s*aspect-ratio:\s*3\s*\/\s*4;/);
  assert.ok(!/\.diag-photo-grid\.cols-2\s+\.diag-photo\s*\{\s*aspect-ratio:\s*4\s*\/\s*3;/.test(style));
  assert.match(style, /\.photo-thumb\s*\{[^}]*object-fit:\s*contain;/);
  assert.match(style, /\.diag-photo\s+img\s*\{[^}]*object-fit:\s*contain;/);

  const opsBody = extractFnBody(script, 'buildDiagOps');
  assert.ok(opsBody.includes('Math.round(tileW * 4 / 3)'), '2-col OHSA tileH should use 4/3 portrait ratio');
  assert.ok(!opsBody.includes('tileW * 0.75'), 'legacy 4:3 landscape tileH must be removed');
  assert.ok(opsBody.includes("fit: 'contain'"), 'img op should carry fit: contain');

  const paintBody = extractFnBody(script, 'paintImgOp');
  assert.ok(!paintBody.includes('Math.max'), 'paintImgOp must not use Math.max cover crop');
  assert.ok(paintBody.includes('diagPhotoRect'), 'paintImgOp must use shared diagPhotoRect helper');
  assert.match(style, /\.guide-line\.guide-v\s+\.guide-tag\s*\{[^}]*top:\s*6px;/, 'vertical guide tag must sit at top so toes are never obscured');
  assert.ok(!/\.guide-line\.guide-v\s+\.guide-tag\s*\{[^}]*bottom:\s*6px;/.test(style));
  const drawGuidesBody = extractFnBody(script, 'drawGuideLinesOnCanvas');
  assert.ok(drawGuidesBody.includes('rect.y + 6') && !drawGuidesBody.includes('rect.y + rect.h - th - 6'), 'canvas vertical guide tag must sit at top');
});

await check('2. canvas ops: 9:16 and 3:4 photos fit completely inside 3:4 tile with contain rect, 0 photos = no photo section', () => {
  const h = createHarness();
  h.seed();
  const emptyOps = h.api.diagOps();
  assert.equal(emptyOps.ops.filter((o) => o.t === 'img').length, 0);

  h.api.setPhoto('ohsa_front', SYNTH_URL, { width: 900, height: 1200, name: 'of.png' });
  h.api.setPhoto('ohsa_side', SYNTH_URL, { width: 1080, height: 1920, name: 'os.png' });
  const built = h.api.diagOps();
  const imgs = built.ops.filter((o) => o.t === 'img');
  assert.equal(imgs.length, 2);

  for (const op of imgs) {
    assert.equal(op.fit, 'contain');
    assert.ok(op.h > op.w, `tile should be portrait (${op.w}x${op.h})`);
    const rect = h.api.photoRect(op, op.iw, op.ih);
    assert.ok(rect.x >= op.x - 0.001 && rect.y >= op.y - 0.001, 'photo left/top must stay inside tile');
    assert.ok(rect.x + rect.w <= op.x + op.w + 0.001, 'photo right must stay inside tile');
    assert.ok(rect.y + rect.h <= op.y + op.h + 0.001, 'photo bottom must stay inside tile');
  }
  const frontRect = h.api.photoRect(imgs[0], 900, 1200);
  const sideRect = h.api.photoRect(imgs[1], 1080, 1920);
  assert.ok(Math.abs(frontRect.w - imgs[0].w) < 1 && Math.abs(frontRect.h - imgs[0].h) < 1, '3:4 fills tile');
  assert.ok(sideRect.w < imgs[1].w && Math.abs(sideRect.h - imgs[1].h) < 1, '9:16 letterboxes left/right only, full height kept');
});

await check('3. guide lines: default OFF, toggle ON, nudge/set normalized coords, diagOps parity, cache invalidation, persist step nav, reset on remove/replace', () => {
  const h = createHarness();
  h.seed();
  h.api.setPhoto('ohsa_front', SYNTH_URL, { width: 900, height: 1200 });
  h.api.setPhoto('ohsa_side', SYNTH_URL, { width: 1080, height: 1920 });

  const defs = h.api.guideDefaults();
  const initial = h.api.guides('ohsa_front');
  assert.equal(initial.v.on, false);
  assert.equal(initial.shoulder.on, false);
  assert.equal(initial.pelvis.on, false);
  assert.equal(initial.knee.on, false);
  assert.equal(initial.v.pos, defs.v);

  h.api.setGuide('ohsa_side', {
    v: { on: true, pos: 0.44 },
    shoulder: { on: true, pos: 0.26 },
    pelvis: { on: true, pos: 0.54 },
    knee: { on: true, pos: 0.79 },
  });
  h.api.nudgeGuide('ohsa_side', 'shoulder', -0.01);
  const updated = h.api.guides('ohsa_side');
  assert.equal(updated.shoulder.pos, 0.25);

  const built1 = h.api.diagOps();
  const sideOp = built1.ops.find((o) => o.t === 'img' && o.slotId === 'ohsa_side');
  assert.ok(sideOp && sideOp.guideLines.length === 4);
  const rect = h.api.photoRect(sideOp, 1080, 1920);
  const vLine = sideOp.guideLines.find((l) => l.key === 'v');
  const sLine = sideOp.guideLines.find((l) => l.key === 'shoulder');
  assert.ok(Math.abs(vLine.x1 - (rect.x + rect.w * 0.44)) < 0.01);
  assert.ok(Math.abs(sLine.y1 - (rect.y + rect.h * 0.25)) < 0.01);
  assert.ok(Math.abs(sLine.x1 - rect.x) < 0.01 && Math.abs(sLine.x2 - (rect.x + rect.w)) < 0.01);

  // Confirm Step 2 <-> Step 3 preserves guide state
  h.api.goStep(2);
  h.api.goStep(3);
  assert.equal(h.api.guides('ohsa_side').shoulder.pos, 0.25);

  // Verify cache key changes when guide moves
  const keyFnBody = extractFnBody(script, 'diagPngKey');
  assert.ok(keyFnBody.includes('guideKeyPart()'));

  // Replace photo resets guides
  h.api.setPhoto('ohsa_side', SYNTH_URL, { width: 900, height: 1200 });
  assert.equal(h.api.guides('ohsa_side').shoulder.on, false);
  assert.equal(h.api.guides('ohsa_side').shoulder.pos, defs.shoulder);

  // Remove photo resets guides
  h.api.setGuide('ohsa_front', { v: { on: true, pos: 0.3 } });
  h.api.removePhoto('ohsa_front');
  assert.equal(h.api.guides('ohsa_front').v.on, false);
  assert.equal(h.api.guides('ohsa_front').v.pos, defs.v);

  assert.equal(h.stats.storageWrites, 0, 'guides and photos must never write localStorage');
});

await check('4. export fallback sheet: iOS/in-app UA, toBlob null + dataURL failure, empty blob, AbortError silent, close revokes objectURL, retry works', async () => {
  // iOS UA -> preview sheet with real <img> src, close revokes objectURL
  const ios = createHarness({ userAgent: IOS_UA });
  ios.seed();
  const rIos = await ios.api.saveImage();
  assert.equal(rIos.method, 'preview');
  const sh = ios.api.previewSheet();
  assert.equal(sh.visible, true);
  assert.equal(sh.hasImg, true);
  assert.ok(sh.imgSrcLength > 0);
  assert.equal(sh.canRetry, true);
  assert.equal(ios.stats.createdUrls.length, 1);
  assert.equal(ios.stats.downloads.length, 0);
  ios.api.closePreviewSheet();
  assert.equal(ios.api.previewSheet().visible, false);
  assert.equal(ios.stats.revokedUrls.length, 1);

  // In-app UA (KakaoTalk)
  const kakao = createHarness({ userAgent: KAKAO_UA });
  kakao.seed();
  assert.equal(kakao.api.isInAppBrowser(), true);
  const rKakao = await kakao.api.savePhotoOneTap();
  assert.equal(rKakao.method, 'preview');
  assert.equal(kakao.api.previewSheet().visible, true);
  assert.equal(kakao.stats.downloads.length, 0);

  // toBlob null + toDataURL failure -> retryable error sheet (no broken img)
  const fail = createHarness({ canvasMode: 'toblob-null-fail-dataurl' });
  fail.seed();
  const rFail = await fail.api.saveImage();
  assert.equal(rFail.ok, false);
  assert.equal(fail.api.previewSheet().visible, true);
  assert.equal(fail.api.previewSheet().errorMode, true);
  assert.equal(fail.api.previewSheet().hasImg, false);
  assert.equal(fail.api.previewSheet().canRetry, true);

  // Recovery retry succeeds and renders <img>
  fail.setEnv({ canvasMode: 'ok' });
  const retryP1 = fail.api.savePreviewRetry();
  assert.equal(fail.el('preview-retry-btn').disabled, true, 'retry button must be disabled while busy');
  const retryBusy = await fail.api.savePreviewRetry();
  assert.equal(retryBusy.reason, 'busy', 'concurrent retry must be rejected');
  const rRetry = await retryP1;
  assert.equal(rRetry.ok, true);
  assert.equal(fail.el('preview-retry-btn').disabled, false);
  assert.equal(fail.api.previewSheet().visible, true);
  assert.equal(fail.api.previewSheet().hasImg, true);

  // Closing sheet while retry is in flight must not reopen sheet
  const closeRace = fail.api.savePreviewRetry();
  fail.api.closePreviewSheet();
  const raceRes = await closeRace;
  assert.equal(raceRes.reason, 'superseded');
  assert.equal(fail.api.previewSheet().visible, false);

  // Empty 0-byte blob -> error sheet (never false success)
  const empty = createHarness({ canvasMode: 'empty-blob' });
  empty.seed();
  const rEmpty = await empty.api.saveImage();
  assert.equal(rEmpty.ok, false);
  assert.equal(empty.api.previewSheet().visible, true);
  assert.equal(empty.api.previewSheet().errorMode, true);

  // 2x encoding failure auto-retries once at scale=1
  const fallback1x = createHarness({ canvasMode: 'fail-2x-only' });
  fallback1x.seed();
  const built1x = await fallback1x.api.buildImage();
  assert.equal(built1x.scale, 1);
  assert.ok(built1x.blob.size > 0);

  // AbortError on share must NOT open preview sheet
  const ab = createHarness({ shareBehavior: 'abort' });
  ab.seed();
  const rAb = await ab.api.saveImage();
  assert.equal(rAb.ok, false);
  assert.equal(rAb.reason, 'aborted');
  assert.equal(ab.api.previewSheet().visible, false);

  // NotAllowedError keeps #share-fallback AND opens real <img> preview sheet
  const na = createHarness({ shareBehavior: 'not-allowed' });
  na.seed();
  const rNa = await na.api.saveImage();
  assert.equal(rNa.ok, false);
  assert.equal(rNa.reason, 'not-allowed');
  assert.equal(na.api.shareFallback().visible, true);
  assert.equal(na.api.previewSheet().visible, true);
  assert.equal(na.api.previewSheet().hasImg, true);

  // FileReader dataURL fallback close-during-read must NOT reopen preview sheet
  const fr = createHarness({ deferFileReader: true });
  fr.seed();
  fr.window.URL.createObjectURL = () => { throw new Error('no-object-url'); };
  const frP = fr.api.savePreviewRetry();
  for (let i = 0; i < 10 && fr.pendingFileReadCount() === 0; i++) await Promise.resolve();
  assert.equal(fr.pendingFileReadCount(), 1, 'FileReader read should be pending before close');
  fr.api.closePreviewSheet();
  fr.flushFileReads();
  const frRes = await frP;
  assert.equal(frRes.reason, 'superseded');
  assert.equal(fr.api.previewSheet().visible, false);
});

await check('5. one-liner input: exact label, reflected in summaryText/diagData/diagOps/DOM, hidden/omitted when empty, included in cache key', () => {
  assert.ok(html.includes('<label class="field-label" for="ot-oneliner">오티 한줄평 / 전할 말</label>'));
  assert.match(html, /<textarea[^>]*id="ot-oneliner"[^>]*maxlength="120"/);
  assert.ok(html.includes('종합 코칭 메모'), 'existing coach note must remain');

  const h = createHarness();
  h.seed();
  // Empty/whitespace
  h.el('ot-oneliner').value = '   ';
  h.el('ot-oneliner').dispatchEvent('input');
  h.api.render();
  assert.equal(h.el('diag-oneliner-wrap').hidden, true);
  assert.ok(!h.api.summaryText().includes('오티 한줄평 / 전할 말'));
  assert.equal(h.api.diagData().oneliner, '');
  const emptyOlOps = h.api.diagOps().ops.filter((o) => o.t === 'text' && String(o.text).includes('오티 한줄평'));
  assert.equal(emptyOlOps.length, 0);

  // Filled
  const msg = '오늘 스쿼트 자세가 좋아지셨어요. 다음 시간엔 상체 가동성부터 가볍게 가요!';
  h.el('ot-oneliner').value = msg;
  h.el('ot-oneliner').dispatchEvent('input');
  h.api.render();
  assert.equal(h.el('diag-oneliner-wrap').hidden, false);
  assert.equal(h.el('diag-oneliner').textContent, msg);
  assert.ok(h.api.summaryText().includes('✍️ 오티 한줄평 / 전할 말\n' + msg));
  assert.equal(h.api.diagData().oneliner, msg);
  const filledOlOps = h.api.diagOps().ops.filter((o) => o.t === 'text' && String(o.text).includes('오티 한줄평 / 전할 말'));
  assert.equal(filledOlOps.length, 1);

  const keyBody = extractFnBody(script, 'diagPngKey');
  assert.ok(keyBody.includes('oneLinerText()'));
  assert.equal(h.stats.storageWrites, 0);
});

await check('6. one-tap photo save button: adjacent to existing button, preserves existing label, desktop download 1x & 0 share, iOS preview 1x & 0 share, busy lock', async () => {
  assert.ok(html.includes('id="save-image-btn">🖼️ 진단표 이미지 저장 / 공유</button>'));
  assert.ok(html.includes('id="save-photo-btn">⚡ 사진 바로 저장</button>'));

  // Desktop: direct download, 0 share calls even if share is supported
  const d = createHarness({ shareBehavior: 'ok' });
  d.seed();
  const resD = await d.api.savePhotoOneTap();
  assert.equal(resD.ok, true);
  assert.equal(resD.method, 'download');
  assert.equal(d.stats.downloads.length, 1);
  assert.equal(d.stats.shares.length, 0);

  // Cached first-tick execution
  await d.api.prerender();
  d.stats.downloads.length = 0;
  const p = d.api.savePhotoOneTap();
  assert.equal(d.stats.downloads.length, 1, 'cached one-tap must trigger download synchronously on first tick');
  await p;

  // Busy lock disables both image buttons
  const lock = createHarness();
  lock.seed();
  const p1 = lock.api.savePhotoOneTap();
  assert.equal(lock.el('save-image-btn').disabled, true);
  assert.equal(lock.el('save-photo-btn').disabled, true);
  const p2 = await lock.api.saveImage();
  assert.equal(p2.reason, 'busy');
  await p1;
  assert.equal(lock.el('save-image-btn').disabled, false);
  assert.equal(lock.el('save-photo-btn').disabled, false);

  // iOS: opens preview sheet with 0 share calls
  const ios = createHarness({ userAgent: IOS_UA, shareBehavior: 'ok' });
  ios.seed();
  const resIos = await ios.api.savePhotoOneTap();
  assert.equal(resIos.method, 'preview');
  assert.equal(ios.api.previewSheet().visible, true);
  assert.equal(ios.stats.shares.length, 0);
});

await check('7. PDF save button: exact label, synchronous window.print 1x with latest summary rendered, @page A4 & @media print rules, zero PDF libs, % guide lines', () => {
  assert.ok(html.includes('id="print-pdf-btn">📄 PDF로 저장</button>'));
  assert.ok(!/jsPDF|html2pdf|html2canvas|pdf-lib/i.test(html), 'external PDF libraries are forbidden');
  assert.ok(!/<script[^>]+src=/i.test(html), 'external scripts are forbidden');
  assert.match(style, /@page\s*\{\s*size:\s*A4\s+portrait;/);
  assert.match(style, /@media\s+print\s*\{/);

  const printBlock = style.slice(style.indexOf('@media print'));
  for (const sel of ['.ot-head', '#stepbar', '#privacy-strip', '#inquiry-banner', '.page-foot', '#toast', '#step-1', '#step-2', '#copy-summary', '#save-image-btn', '#save-photo-btn', '#print-pdf-btn', '#share-fallback', '#convert-btn', '#step3-back', '[role="dialog"]']) {
    assert.ok(printBlock.includes(sel), `@media print must hide ${sel}`);
  }
  assert.ok(printBlock.includes('#step-3 { display: block !important; }'));
  assert.ok(printBlock.includes('[hidden] { display: none !important; }'));
  assert.ok(printBlock.includes('break-inside: avoid'));
  assert.ok(!printBlock.includes('transform: scale'));
  assert.ok(printBlock.includes('background: #ffffff !important'));
  assert.ok(printBlock.includes('print-color-adjust: exact'));

  const h = createHarness();
  h.seed();
  h.el('ot-oneliner').value = '인쇄 직전 반영 테스트';
  h.api.printPdf();
  assert.equal(h.stats.prints, 1);
  assert.equal(h.el('diag-oneliner').textContent, '인쇄 직전 반영 테스트');
  assert.equal(h.el('diag-oneliner-wrap').hidden, false);

  // Confirm print overlay uses % positions
  const ovBody = extractFnBody(script, 'buildGuideOverlayEl');
  assert.ok(ovBody.includes("+ '%'") && ovBody.includes('diagPhotoRect'));
});

await check('8. regression: 5 check items, BMR/TDEE/macros, photo constants, existing share-first flow', async () => {
  assert.ok(script.includes('var PHOTO_MAX_SIDE = 1200;'));
  assert.ok(script.includes('var PHOTO_JPEG_QUALITY = 0.85;'));

  const h = createHarness({ shareBehavior: 'ok' });
  h.seed();
  assert.equal(h.api.items().length, 5);
  const c = h.api.calc();
  // Mifflin-St Jeor male: 10*72 + 6.25*175 - 5*29 + 5 = 720 + 1093.75 - 145 + 5 = 1673.75 -> bmr 1674, tdee round(1673.75*1.55)=2594
  assert.equal(c.bmr, 1674);
  assert.equal(c.tdee, 2594);
  assert.equal(c.target, 2594);
  assert.equal(c.pro, 130);

  // Existing share-first button calls navigator.share
  await h.api.prerender();
  const res = await h.api.saveImage();
  assert.equal(res.ok, true);
  assert.equal(res.method, 'share');
  assert.equal(h.stats.shares.length, 1);
});

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
