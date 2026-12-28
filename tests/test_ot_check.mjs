import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const html = fs.readFileSync(path.join(REPO, 'ot-check.html'), 'utf8');
const checkin = fs.readFileSync(path.join(REPO, 'checkin.html'), 'utf8');
const pt = fs.readFileSync(path.join(REPO, 'pt.html'), 'utf8');

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL: ${name}\n  ${err.message}`);
  }
}

check('forbidden words and legacy ad/link remnants are absent (including comments)', () => {
  const re = /치료|완치|진단|강요|무조건|100%|보장|해결|압박스타킹|보디빌딩|2030|40[~∼]60대|1층|checkin\.html|퇴근할 때 종아리 붓기|무료 체크 시간대 고르기/i;
  const match = html.match(re);
  assert.equal(match, null, `Found forbidden token: ${match && match[0]}`);
});

check('confirmed address, floor, hours, phone, and map URLs are present', () => {
  assert.ok(html.includes('서울 서대문구 성산로 565, 2층 (MCT GYM 신촌점)'));
  assert.ok(html.includes('센터 24시간 · 상담 10:00~23:00 · 주차 불가'));
  assert.ok(html.includes('tel:010-2039-1928'));
  assert.ok(html.includes('https://map.naver.com/p/search/%EC%84%9C%EC%9A%B8%20%EC%84%9C%EB%8C%80%EB%AC%B8%EA%B5%AC%20%EC%84%B1%EC%82%B0%EB%A1%9C%20565'));
  assert.ok(html.includes('https://map.kakao.com/?q=%EC%84%9C%EC%9A%B8%20%EC%84%9C%EB%8C%80%EB%AC%B8%EA%B5%AC%20%EC%84%B1%EC%82%B0%EB%A1%9C%20565'));
  assert.match(html, /target="_blank"\s+rel="noopener"/);
});

check('secondary link to pt.html (trainer intro & reviews) is present once', () => {
  const links = html.match(/href="pt\.html"/g) || [];
  assert.equal(links.length, 1, `expected 1 pt.html link, got ${links.length}`);
  assert.ok(html.includes('>송보민 트레이너 소개 · 후기 보기 →</a>'));
  assert.match(html, /class="btn-secondary pt-link"\s+href="pt\.html"/);
});

check('no external scripts, stylesheets, iframes, or font CDNs', () => {
  assert.ok(!/<script[^>]+src=/i.test(html));
  assert.ok(!/<link[^>]+href=["']https?:/i.test(html));
  assert.ok(!/<iframe/i.test(html));
  assert.ok(!/fonts\.googleapis|cdn\.jsdelivr|unpkg\.com|googletagmanager|fbevents/i.test(html));
});

check('optimized center photo assets exist and are <= 200KB', () => {
  const webp = path.join(REPO, 'assets/img/ot-check-center.webp');
  const jpg = path.join(REPO, 'assets/img/ot-check-center.jpg');
  assert.ok(fs.existsSync(webp), 'ot-check-center.webp missing');
  assert.ok(fs.existsSync(jpg), 'ot-check-center.jpg missing');
  assert.ok(fs.statSync(webp).size <= 200 * 1024, 'webp > 200KB');
  assert.ok(fs.statSync(jpg).size <= 200 * 1024, 'jpg > 200KB');
  assert.ok(html.includes('assets/img/ot-check-center.webp'));
  assert.ok(html.includes('assets/img/ot-check-center.jpg'));
  assert.ok(html.includes('loading="eager"'));
  assert.ok(html.includes('fetchpriority="high"'));
  assert.ok(html.includes('alt="MCT GYM 신촌점 내부 — 밝은 조명과 웨이트 머신, 거울이 있는 센터"'));
});

check('privacy consent wording matches checkin.html verbatim', () => {
  const exactTitle = '개인정보 수집·이용 동의 (필수)';
  const exactLine1 = '수집 항목: 이름 · 전화번호 · 운동 설문';
  const exactLine2 = '이용 목적: 무료 OT·PT 상담 연락 및 사전 분석';
  assert.ok(checkin.includes(exactTitle) && html.includes(exactTitle));
  assert.ok(checkin.includes(exactLine1) && html.includes(exactLine1));
  assert.ok(checkin.includes(exactLine2) && html.includes(exactLine2));
});

check('time slot codes match checkin.html OT_MULTI_ORDER.time', () => {
  const codes = [
    'weekday_morning',
    'weekday_afternoon',
    'weekday_evening',
    'weekend_morning',
    'weekend_afternoon',
  ];
  for (const c of codes) {
    assert.ok(checkin.includes(c), `checkin missing ${c}`);
    assert.ok(html.includes(`data-time="${c}"`), `ot-check missing data-time="${c}"`);
  }
});

check('Supabase endpoint and publishable key match checkin.html DEFAULT_SB (without printing key)', () => {
  const mCk = checkin.match(/var DEFAULT_SB\s*=\s*\{\s*url:\s*'([^']+)',\s*key:\s*'([^']+)'\s*\}/);
  const mOt = html.match(/var DEFAULT_SB\s*=\s*\{\s*url:\s*'([^']+)',\s*key:\s*'([^']+)'\s*\}/);
  assert.ok(mCk && mOt, 'DEFAULT_SB pattern not found');
  assert.equal(mOt[1], mCk[1], 'Supabase URL mismatch');
  assert.equal(mOt[2], mCk[2], 'Supabase publishable key mismatch');
});

check('INSERT headers and payload exclude forbidden server columns', () => {
  assert.ok(html.includes("'Prefer': 'return=minimal'"));
  assert.ok(!/Authorization/i.test(html), 'Must not attach Authorization header');
  assert.ok(html.includes("var OT_TABLE = 'pt_ot_inquiries'"));
  assert.ok(html.includes("var OT_DONE_KEY = 'mct_ot_submitted_v1'"));
  for (const col of ['sex: null', 'height: null', 'weight: null', 'experience: null', 'goal: null', 'preferred_days: null', 'privacy_consent: true']) {
    assert.ok(html.includes(col), `Missing payload field: ${col}`);
  }
  const rowBlock = html.match(/var row\s*=\s*\{[\s\S]*?\};/);
  assert.ok(rowBlock, 'row object not found');
  for (const bad of ['status:', 'converted_client_id:', 'created_at:', 'updated_at:']) {
    assert.ok(!rowBlock[0].includes(bad), `Forbidden column in INSERT payload: ${bad}`);
  }
});

check('MCT dark + green brand palette (pt-common.css dark tokens) is applied', () => {
  for (const tok of ['--paper: #101310', '--card: #181c18', '--card-2: #222822', '--ink: #eef2ec', '--ink-soft: #b7c1b8', '--ink-faint: #9aa596', '--line: #2b332a', '--line-2: #3a453a', '--mct: #22c55e', '--mct-hover: #16a34a', '--mct-soft: rgba(34, 197, 94, .14)', '--mct-line: rgba(34, 197, 94, .40)', '--err: #fca5a5', '--err-bg: rgba(239, 68, 68, .12)', '--err-line: rgba(239, 68, 68, .45)']) {
    assert.ok(html.includes(tok), `Missing dark palette token: ${tok}`);
  }
  assert.ok(html.includes('background: var(--cta-bg)'), 'primary CTA gradient not applied');
  assert.ok(html.includes('color: var(--mct-ink)'), 'CTA ink #052e16 not applied');
  assert.ok(/linear-gradient\(135deg, #22c55e, #16a34a\)/.test(html), 'CTA gradient mismatch');
  assert.ok(html.includes('content="#101310"'), 'theme-color meta not #101310');
  assert.ok(html.includes('name="color-scheme" content="dark"'), 'color-scheme meta missing');
  assert.ok(html.includes('color-scheme: dark'), 'color-scheme CSS missing');
  for (const old of ['#0d6f68', '#0a5852', '#FAF8F4', '#EAF4F3', '#B7DBD8', '#A4262C', '#FDF2F2', '#D98286', '#EAE5DC', '#BFC6C0', '#677068', '13, 111, 104']) {
    assert.ok(!html.includes(old), `Legacy light palette color remains: ${old}`);
  }
});

check('ot-check accessibility and layout basics are preserved', () => {
  assert.ok(html.includes('font-size: 17.5px'));
  assert.ok(html.includes('word-break: keep-all'));
  assert.ok(html.includes('viewport-fit=cover'));
  assert.ok(html.includes('env(safe-area-inset-bottom)'));
  assert.ok(html.includes('prefers-reduced-motion'));
  assert.ok(html.includes('aria-live="polite"'));
  assert.ok(html.includes('<form id="ot-form"'));
});

check('pt.html address reads 2층 and no legacy 1층 remains', () => {
  assert.ok(!/1층/.test(pt), 'pt.html still contains 1층');
  assert.ok(pt.includes('서울 서대문구 성산로 565, 2층 MCT GYM'));
});

console.log(`\n[test_ot_check.mjs] Passed: ${passed}, Failed: ${failed}`);
if (failed > 0) process.exit(1);
