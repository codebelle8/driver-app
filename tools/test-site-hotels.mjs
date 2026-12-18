/**
 * 紹介サイトの、ホテルごとのページ（/hotels/…）を確かめる（2026-12-18）。
 *
 *   npx serve -l 4300 site                         （別の窓で）
 *   node tools/test-site-hotels.mjs
 *   node tools/test-site-hotels.mjs https://kurumayosenavi.com
 *
 * **何を見るか**
 *   中身   … 開ける／題・説明・見出し／アプリの入り方の文章が、いまのデータベースと一字一句同じ／
 *            確かめた日と、公式サイトへのリンク／ホテルが運営するページではないという断り
 *   載せないもの … レジデンスの名前・位置の数字・運営の内部メモ・注意事項が、html のどこにも無い
 *            （データベースの値と突き合わせる）。地図と写真も無い
 *   検索   … 正規の住所／検索に載せる／schema.org が正しい JSON で、Hotel とパンくずがある。
 *            自分の住所を「ホテルの住所」として名乗らない／sitemap.xml に載っている
 *   リンク … トップからたどれる／アプリのその施設へつながる／よそのサイトは https
 *   崩れ   … 4つの幅で横にはみ出さない／図の中の文字が小さすぎない／字の濃さ（4.5 以上）
 *   誤り   … 画面の誤り・読めないファイルが無い
 */
import { chromium } from 'playwright';

import { connect } from './lib/member.mjs';
import { HOTELS } from './lib/site-hotels.mjs';

const BASE = (process.argv[2] ?? 'http://localhost:4300').replace(/\/$/, '');
const REMOTE = !/localhost|127\.0\.0\.1/.test(BASE);
const SITE_URL = 'https://kurumayosenavi.com';
const APP_URL = 'https://app.kurumayosenavi.com/';
const WIDTHS = [320, 390, 768, 1280];

const failures = [];
let passed = 0;
function check(label, ok, detail = '') {
  if (ok) {
    passed++;
    console.log(`  PASS  ${label}`);
  } else {
    failures.push(label);
    console.log(`  FAIL  ${label}`);
    if (detail) console.log(`        ${String(detail).slice(0, 400)}`);
  }
}

const { url: api, svc } = connect();
const rows = await (
  await fetch(
    `${api}/rest/v1/facilities?select=id,code,name,status,lat,lng,note_internal,categories(name),entry_points(code,is_active,sort_order,nav_lat,nav_lng,dropoff_lat,dropoff_lng,approach_text,note_internal,cautions(body))&limit=1000`,
    { headers: svc },
  )
).json();
if (!Array.isArray(rows)) throw new Error(`施設を読めません: ${JSON.stringify(rows).slice(0, 200)}`);
const residences = rows.filter((f) => f.categories?.name === 'レジデンス').map((f) => f.name);

let browser;
try {
  browser = await chromium.launch({ channel: 'msedge' });
  console.log(`ホテルごとのページの検査: ${BASE}（${HOTELS.length}件）\n`);

  const sitemap = await (await fetch(`${BASE}/sitemap.xml`)).text();
  const top = await (await fetch(`${BASE}/`)).text();
  check('レジデンスの一覧を読めている（突き合わせに使う）', residences.length > 0, String(residences.length));

  for (const def of HOTELS) {
    const path = `/hotels/${def.slug}`;
    const full = `${SITE_URL}${path}`;
    const f = rows.find((r) => r.code === def.code);
    console.log(`--- ${def.officialName}（${path}） ---`);
    check('公開中のホテル', f?.status === 'published' && f.categories?.name === 'ホテル', `${f?.status} ${f?.categories?.name}`);
    if (!f) continue;
    const name = def.name ?? f.name; /* ページでの名前。公式と違うときだけ def.name */

    const res = await fetch(`${BASE}${path}`);
    const html = await res.text();
    check('開ける（200）', res.status === 200, String(res.status));

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'ja-JP' });
    const page = await ctx.newPage();
    const errors = [];
    const missing = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('response', (r) => {
      if (r.status() >= 400 && r.url().startsWith(BASE)) missing.push(`${r.status()} ${r.url()}`);
    });
    await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
    const text = await page.locator('main').innerText();

    /* 中身 */
    const title = await page.title();
    check('題に、ホテルの名前と「車寄せ」', title.startsWith(`${name}の車寄せ｜`) && title.endsWith('｜車寄せナビ'), title);
    check('題が長すぎない（40字まで）', title.length <= 40, `${title.length}字`);
    const desc = await page.locator('meta[name="description"]').getAttribute('content');
    check('説明に、ホテルの名前・車寄せ・地域。120字まで', desc.includes(name) && desc.includes('車寄せ') && desc.includes(def.address.locality) && desc.length <= 120, `${desc.length}字 ${desc}`);
    check('大きな見出しは1つで、ホテルの車寄せ', (await page.locator('h1').count()) === 1 && (await page.locator('h1').innerText()).replace(/\s/g, '') === `${name}の車寄せ`.replace(/\s/g, ''));
    check('答えを最初に出す', text.includes(def.answer));
    const entries = f.entry_points.filter((e) => e.is_active).sort((a, b) => a.sort_order - b.sort_order);
    const quotes = await page.locator('.ht-quote blockquote').evaluateAll((els) => els.map((b) => [...b.querySelectorAll('p')].map((p) => p.textContent).join('\n')));
    check(
      '入り方の文章が、いまのデータベースと一字一句同じ',
      entries.length > 0 && JSON.stringify(quotes) === JSON.stringify(entries.map((e) => e.approach_text.split(/[\r\n]+/).join('\n'))),
      JSON.stringify(quotes),
    );
    if (entries.length > 1) {
      const codes = entries.map((e) => e.code).join();
      const shown = async (sel) => (await page.locator(sel).allInnerTexts()).map((t) => t.trim()[0]).join();
      check('目印が2つ以上なら、記号がアプリの目印と同じで、説明・図・文章の3つにそろう',
        (await shown('.ht-entrance__code')) === codes && (await shown('.ht-quote__entry')) === codes &&
          (await page.locator('.ht-figure__svg [data-entry]').evaluateAll((ts) => ts.map((x) => x.textContent).sort().join())) === entries.map((e) => e.code).sort().join(), codes);
    }
    check('「現地調査前です」のままではない', !html.includes('現地調査前'));
    check('公式サイトで確かめた日と、そのリンク', text.includes('公式サイト') && def.sources.every(([, u]) => html.includes(`href="${u}"`)) && /\d{4}年\d{1,2}月\d{1,2}日に、ホテルの公式サイト/.test(text));
    check('ホテルが運営するページではない、と断っている', text.includes('ホテルが運営するものではありません'));

    /* 載せないもの */
    const found = residences.filter((n) => html.includes(n));
    check('レジデンスの名前が無い', found.length === 0, found.join(' / '));
    const numbers = [f.lat, f.lng, ...f.entry_points.flatMap((e) => [e.nav_lat, e.nav_lng, e.dropoff_lat, e.dropoff_lng])]
      .filter((n) => n != null)
      .map((n) => String(n).slice(0, 7));
    check('位置の数字が無い', numbers.length >= 2 && !numbers.some((n) => html.includes(n)), numbers.filter((n) => html.includes(n)).join(' '));
    const secrets = [f.note_internal, ...f.entry_points.map((e) => e.note_internal), ...f.entry_points.flatMap((e) => (e.cautions ?? []).map((c) => c.body))].filter((s) => s && s.trim().length >= 4);
    check(`内部メモと注意事項が無い（突き合わせ ${secrets.length}件）`, !secrets.some((s) => html.includes(s.trim())));
    check('地図・写真が無い', !/maps\.google|google\.com\/maps|maps\.gstatic|<iframe|supabase/i.test(html) && (await page.locator('main img').count()) === 0);

    /* 検索 */
    check('正規の住所', (await page.locator('link[rel="canonical"]').getAttribute('href')) === full);
    check('検索に載せる', !/noindex/.test(html) && (!REMOTE || !/noindex/.test(res.headers.get('x-robots-tag') ?? '')));
    check('共有の題・説明・住所', (await page.locator('meta[property="og:title"]').getAttribute('content')) === title && (await page.locator('meta[property="og:description"]').getAttribute('content')) === desc && (await page.locator('meta[property="og:url"]').getAttribute('content')) === full);
    let graph = [];
    try {
      graph = JSON.parse(await page.locator('script[type="application/ld+json"]').textContent())['@graph'];
    } catch {
      /* 下の検査で落ちる */
    }
    const web = graph.find((n) => n['@type'] === 'WebPage');
    const crumbs = graph.find((n) => n['@type'] === 'BreadcrumbList')?.itemListElement ?? [];
    check('schema.org に、このページと、ホテルの名前・住所', web?.url === full && web?.about?.['@type'] === 'Hotel' && web.about.name === def.officialName && web.about.address?.addressLocality === def.address.locality);
    check('ホテルの住所（url）は公式サイト。自分のページを名乗らない', web?.about?.url === def.officialUrl && !/kurumayosenavi/.test(web.about.url));
    check('パンくずが、画面の並びと同じ', crumbs.length === 2 && JSON.stringify(crumbs.map((c) => c.name)) === JSON.stringify((await page.locator('.ht-crumbs li').allInnerTexts()).map((t) => t.replace(/^›\s*/, '').trim())) && crumbs.at(-1)?.item === full, JSON.stringify(crumbs));
    check('sitemap.xml に載っている', sitemap.includes(`<loc>${full}</loc>`));

    /* リンク */
    check('トップからたどれる', top.includes(`href="${path}"`));
    const app = await page.locator('.ht-app__button').getAttribute('href');
    check('アプリのその施設へつながる', app === `${APP_URL}facility/${f.id}`, app);
    const outside = await page.locator('main a[href^="http"]').evaluateAll((as) => as.map((a) => a.href));
    check('よそへのリンクは https だけ', outside.every((h) => h.startsWith('https://')), outside.join(' '));

    /* 崩れ */
    const wide = [];
    let small = null;
    for (const w of WIDTHS) {
      await page.setViewportSize({ width: w, height: 800 });
      const m = await page.evaluate(() => {
        const svg = document.querySelector('.ht-figure__svg');
        const k = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
        const texts = [...svg.querySelectorAll('text')];
        const box = svg.getBoundingClientRect();
        return {
          sw: document.documentElement.scrollWidth,
          px: Math.min(...texts.map((t) => parseFloat(getComputedStyle(t).fontSize) * k)),
          inside: texts.every((t) => t.getBoundingClientRect().right <= box.right - 8),
        };
      });
      if (m.sw > w) wide.push(`${w}px→${m.sw}px`);
      if (m.px < 12 || !m.inside) small = `${w}px: ${m.px.toFixed(1)}px inside=${m.inside}`;
    }
    check(`${WIDTHS.join('・')}px のどの幅でも横にはみ出さない`, wide.length === 0, wide.join(' / '));
    check('図の中の文字が、どの幅でも12px以上で、枠に収まる', small === null, small);
    const faint = await page.evaluate(() => {
      const lum = ([r, g, b]) => {
        const c = [r, g, b].map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
        return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
      };
      const rgba = (s) => (s.match(/[\d.]+/g) ?? []).map(Number);
      const out = [];
      for (const el of document.querySelectorAll('main *')) {
        if (el.closest('svg') || ![...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim())) continue;
        let bg = [255, 255, 255];
        for (let n = el; n; n = n.parentElement) {
          const b = rgba(getComputedStyle(n).backgroundColor);
          if (b.length === 3 || b[3] === 1) {
            bg = b.slice(0, 3);
            break;
          }
        }
        const [r, g, b, a = 1] = rgba(getComputedStyle(el).color);
        const fg = [r, g, b].map((v, i) => v * a + bg[i] * (1 - a));
        const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x);
        const ratio = (hi + 0.05) / (lo + 0.05);
        if (ratio < 4.5) out.push(`${ratio.toFixed(2)} ${el.textContent.trim().slice(0, 12)}`);
      }
      return out;
    });
    check('字と地の濃さの差が、すべて 4.5 以上', faint.length === 0, faint.join(' / '));
    /* 送らないと読まない画像（lazy）も読ませ、1枚ずつ読み終わるか失敗するまで待つ */
    await page.evaluate(() =>
      Promise.all(
        [...document.images].map((i) => {
          i.loading = 'eager';
          return i.complete ? null : new Promise((done) => (i.onload = i.onerror = done));
        }),
      ),
    );
    const broken = await page.locator('img').evaluateAll((imgs) => imgs.filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.src));
    check('画像がすべて読める', broken.length === 0, broken.join(' '));
    check('画面に誤りが出ない', errors.length === 0, errors.join(' / '));
    check('読めないファイルが無い', missing.length === 0, missing.join(' / '));

    /* トップから実際に押して来られるか */
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const link = page.locator(`a[href="${path}"]`).first();
    await link.scrollIntoViewIfNeeded();
    await link.click();
    await page.waitForURL(`**${path}`, { timeout: 10_000 }).catch(() => undefined);
    check('トップで押すと、このページが開く', new URL(page.url()).pathname === path, page.url());
    await page.locator('.ht-crumbs a').first().click();
    await page.waitForURL((u) => new URL(u).pathname === '/', { timeout: 10_000 }).catch(() => undefined);
    check('パンくずでトップへ戻る', new URL(page.url()).pathname === '/', page.url());
    await ctx.close();
    console.log('');
  }

  const listed = [...sitemap.matchAll(/<loc>[^<]*\/hotels\/([^<]*)<\/loc>/g)].map((m) => m[1]);
  check('sitemap.xml に、無くなったホテルのページが残っていない', listed.length === HOTELS.length, listed.join(' '));
} catch (e) {
  failures.push(`途中で止まった: ${e.message}`);
  console.error(e);
} finally {
  if (browser) await browser.close().catch(() => undefined);
  console.log(`\n合格 ${passed} / 不合格 ${failures.length}`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exitCode = failures.length ? 1 : 0;
}
