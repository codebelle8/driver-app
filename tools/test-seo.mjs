/**
 * 検索（SEO）のための土台を確かめる（2026-11-24〜）。
 *
 *   npx serve -s app/dist/web -l 4291                    （別の窓で。アプリの書き出し。4190 は Node の通信が断る番号）
 *   npx serve -l 4300 site                               （別の窓で。紹介サイト）
 *   node tools/test-seo.mjs                              手元
 *   node tools/test-seo.mjs https://app.kurumayosenavi.com https://kurumayosenavi.com
 *
 * 方針は docs/19-seo.md。アプリと紹介サイトの両方を検索に出し、役目を分ける
 * （紹介サイト＝サービスの説明、アプリ＝使い始める入口）。
 *
 * **アプリ**
 *   頭の情報 … 題に「アプリ」、説明に「ログイン・新規登録」。紹介サイトと同じ題にしない／
 *              正規の住所はトップ／共有の題・説明・画像／schema.org の WebApplication が
 *              正しい JSON で、運営者と紹介サイトを指す。料金は書かない
 *   一覧     … robots.txt が文字のまま届き（アプリの画面に置き換わらない）、読みに来るのを
 *              止めず、ページの一覧を指す／sitemap.xml がトップだけを載せる
 *   載せる範囲 … トップは検索に載せる。トップ以外（/facility/… /mypage など）は、中身が
 *              同じ入口になるため載せない（配信側の見出し。公開先でだけ確かめられる）
 *   画面     … ブラウザで開いても題がそのまま／ホーム画面に置く名前は「車寄せナビ」のまま
 *   アイコン … 検索結果に出るアイコン。トップの指定があり、画像が読め、48×48 より大きい
 *              正方形がある。公開先では「検索に載せない」の見出しが付いていない
 *              （アプリと紹介サイトの両方。2026-11-24〜）
 *
 * **紹介サイト**
 *   頭の情報 … 説明に探される言葉が入り、長すぎない。共有の題・説明も同じ／
 *              正規の住所／schema.org が正しい JSON で、運営者・サイト・アプリ・よくある
 *              ご質問の4つがそろう。運営者の住所とアプリの料金は書かない
 *   ご質問   … schema.org に書いたご質問と答えが、画面に出ている文と一字一句同じ。
 *              施設数が入る「どの地域に…」は入れない
 *   一覧     … sitemap.xml の3ページ（トップ・利用規約・プライバシーポリシー）と、ホテルごとの
 *              ページ（tools/lib/site-hotels.mjs。2026-12-18〜）がすべて開き、
 *              特商法の表記（/law）は載せない／robots.txt が読みに来るのを止めず、一覧を指す
 *   載せる範囲 … トップ・利用規約・プライバシーポリシーは検索に載せる。/law は、ご住所が
 *              載っているため載せない（ページの指定と、公開先では配信側の見出し。2026-11-24〜）
 */
import { chromium } from 'playwright';

import { HOTELS } from './lib/site-hotels.mjs';

const APP = (process.argv[2] ?? 'http://localhost:4291').replace(/\/$/, '');
const SITE = (process.argv[3] ?? 'http://localhost:4300').replace(/\/$/, '');
const REMOTE = !/localhost|127\.0\.0\.1/.test(APP);
const SITE_REMOTE = !/localhost|127\.0\.0\.1/.test(SITE);
const APP_URL = 'https://app.kurumayosenavi.com/';
const SITE_URL = 'https://kurumayosenavi.com/';
const SITE_TITLE = '車寄せナビ｜ホテルの車寄せの場所と入り方をドライバーに案内';
/** 紹介サイトの説明に入れる言葉（この言葉で探す人に届けたい。docs/19-seo.md） */
const SITE_WORDS = ['ホテル', '車寄せ', '入り方', 'タクシー', 'ハイヤー'];

let pass = 0;
const failures = [];
function check(label, ok, detail = '') {
  if (ok) {
    pass++;
    console.log(`  PASS  ${label}`);
  } else {
    failures.push(label);
    console.log(`  FAIL  ${label}`);
    if (detail) console.log(`        ${String(detail).slice(0, 300)}`);
  }
}

const attr = (html, re) => html.match(re)?.[1] ?? null;
const meta = (html, key, name) =>
  attr(html, new RegExp(`<meta\\s+${key}="${name}"\\s+content="([^"]*)"`, 's'));

/** 画像の縦横（PNG と ICO だけ。ICO は中のいちばん大きいもの） */
function imageSize(buf) {
  const b = Buffer.from(buf);
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (b.length > 6 && b.readUInt16LE(0) === 0 && b.readUInt16LE(2) === 1) {
    let best = { w: 0, h: 0 };
    for (let i = 0; i < b.readUInt16LE(4); i++) {
      const w = b[6 + i * 16] || 256;
      const h = b[7 + i * 16] || 256;
      if (w > best.w) best = { w, h };
    }
    return best;
  }
  return null;
}

/**
 * 検索結果に出るアイコン。Google はトップに書いた <link rel="icon"> を使う。正方形で、
 * 48×48 より大きいものを勧めている。アイコンの画像が読めること、検索に載せない指定が
 * 付いていないことも見る（配信側の見出しは公開先でだけ確かめられる）。
 */
async function checkSearchIcon(base, html, remote) {
  const links = [...html.matchAll(/<link\b[^>]*\brel="(?:shortcut )?icon"[^>]*>/g)].map((m) => m[0]);
  const icons = [];
  for (const tag of links) {
    const href = attr(tag, /\bhref="([^"]*)"/);
    if (!href) continue;
    const url = new URL(href, `${base}/`).href;
    const r = await fetch(url);
    const size = imageSize(await r.arrayBuffer());
    icons.push({ href, url, status: r.status, type: r.headers.get('content-type') ?? '', robots: r.headers.get('x-robots-tag') ?? '', size });
  }
  const show = icons.map((i) => `${i.href} ${i.status} ${i.size ? `${i.size.w}x${i.size.h}` : '?'} ${i.robots}`).join(' / ');
  check('トップにアイコンの指定がある', icons.length > 0, links.join(' '));
  check('アイコンの画像がすべて読める', icons.length > 0 && icons.every((i) => i.status === 200 && /^image\//.test(i.type)), show);
  check('48×48 より大きい正方形のアイコンがある', icons.some((i) => i.size && i.size.w === i.size.h && i.size.w > 48), show);
  if (remote) {
    check('アイコンに「検索に載せない」の見出しが付いていない', icons.length > 0 && icons.every((i) => !/noindex/.test(i.robots)), show);
  }
}

let browser = null;
try {
  console.log(`検索の土台の検査: アプリ ${APP} ／ 紹介サイト ${SITE}\n`);

  /* ---------------------------------------------------------------------- */
  console.log('--- アプリ：頭の情報 ---');
  const res = await fetch(`${APP}/`);
  const html = await res.text();
  const title = attr(html, /<title>([^<]*)<\/title>/);
  check('トップが開く（200）', res.status === 200, String(res.status));
  check('題に「アプリ」が入り、紹介サイトと同じ題ではない', !!title && title.includes('アプリ') && title !== SITE_TITLE, title);
  const desc = meta(html, 'name', 'description');
  check('説明があり、「ログイン・新規登録」の入口だと分かる', !!desc && desc.includes('ログイン・新規登録'), desc);
  check('説明が長すぎない（120字まで）', !!desc && desc.length <= 120, `${desc?.length}字`);
  check('正規の住所がトップ', attr(html, /<link rel="canonical" href="([^"]*)"/) === APP_URL);
  check('共有の題', !!meta(html, 'property', 'og:title'));
  check('共有の説明', !!meta(html, 'property', 'og:description'));
  check('共有の住所がトップ', meta(html, 'property', 'og:url') === APP_URL);
  const ogImage = meta(html, 'property', 'og:image');
  check('共有の画像が住所から始まる形', !!ogImage && /^https:\/\//.test(ogImage), ogImage);
  if (ogImage) {
    const img = await fetch(ogImage);
    check('共有の画像が読める', img.status === 200 && /image\//.test(img.headers.get('content-type') ?? ''), `${img.status} ${img.headers.get('content-type')}`);
  }

  const ldRaw = attr(html, /<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  let ld = null;
  try {
    ld = JSON.parse(ldRaw ?? '');
  } catch (e) {
    ld = null;
  }
  check('schema.org の書き方が正しい JSON', !!ld, ldRaw?.slice(0, 80));
  check('種類が WebApplication で、名前が「車寄せナビ」', ld?.['@type'] === 'WebApplication' && ld?.name === '車寄せナビ');
  check('住所がトップ', ld?.url === APP_URL);
  check('運営者がレベルサーフェスで、紹介サイトを指す', ld?.publisher?.name === 'レベルサーフェス' && ld?.publisher?.url === SITE_URL);
  check('紹介サイトと同じものだと伝える（sameAs）', Array.isArray(ld?.sameAs) && ld.sameAs.includes(SITE_URL));
  check('料金は書かない（試験提供と有料で変わるため）', !ld?.offers);
  check('ホーム画面に置く名前は「車寄せナビ」のまま', meta(html, 'name', 'apple-mobile-web-app-title') === '車寄せナビ');

  console.log('\n--- アプリ：検索結果のアイコン ---');
  await checkSearchIcon(APP, html, REMOTE);

  /* ---------------------------------------------------------------------- */
  console.log('\n--- アプリ：robots.txt とページの一覧 ---');
  const robots = await fetch(`${APP}/robots.txt`);
  const robotsText = await robots.text();
  check('robots.txt が文字のまま届く（アプリの画面に置き換わらない）', robots.status === 200 && !/<html|<!DOCTYPE/i.test(robotsText), robotsText.slice(0, 60));
  check('読みに来るのを止めない', /User-agent:\s*\*/i.test(robotsText) && !/^Disallow:\s*\/\s*$/im.test(robotsText));
  check('ページの一覧を指す', robotsText.includes(`Sitemap: ${APP_URL}sitemap.xml`));
  const sitemap = await fetch(`${APP}/sitemap.xml`);
  const sitemapText = await sitemap.text();
  const locs = [...sitemapText.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
  check('sitemap.xml が届く', sitemap.status === 200 && sitemapText.includes('<urlset'), sitemapText.slice(0, 60));
  check('載せるのはトップだけ', locs.length === 1 && locs[0] === APP_URL, locs.join(' '));

  /* ---------------------------------------------------------------------- */
  console.log('\n--- アプリ：検索に載せる範囲 ---');
  if (REMOTE) {
    const top = await fetch(`${APP}/`);
    check('トップは検索に載せる（noindex が無い）', !/noindex/.test(top.headers.get('x-robots-tag') ?? ''), top.headers.get('x-robots-tag'));
    for (const path of ['/facility/00000000-0000-0000-0000-000000000000', '/mypage', '/chat-room', '/account']) {
      const r = await fetch(`${APP}${path}`);
      check(`${path} は検索に載せない（中身が同じ入口のため）`, /noindex/.test(r.headers.get('x-robots-tag') ?? ''), r.headers.get('x-robots-tag'));
    }
  } else {
    console.log('  （配信側の見出しは公開先でだけ確かめられる。手元では飛ばす）');
  }

  /* ---------------------------------------------------------------------- */
  console.log('\n--- アプリ：画面 ---');
  browser = await chromium.launch({ channel: 'msedge' });
  const ctx = await browser.newContext({ locale: 'ja-JP', viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${APP}/`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(3000);
  check('ブラウザで開いても題がそのまま', (await page.title()) === title, await page.title());
  check('画面に誤りが出ない', errors.length === 0, errors.join(' / '));
  await ctx.close();

  /* ====================================================================== */
  console.log('\n--- 紹介サイト：頭の情報 ---');
  const siteRes = await fetch(`${SITE}/`);
  const siteHtml = await siteRes.text();
  check('トップが開く（200）', siteRes.status === 200, String(siteRes.status));
  check('題は紹介サイトのもの（アプリと分けている）', attr(siteHtml, /<title>([^<]*)<\/title>/) === SITE_TITLE);
  const siteDesc = meta(siteHtml, 'name', 'description');
  const missing = SITE_WORDS.filter((w) => !siteDesc?.includes(w));
  check(`説明に「${SITE_WORDS.join('・')}」が入っている`, missing.length === 0, missing.join('・'));
  check('説明が長すぎない（120字まで）', !!siteDesc && siteDesc.length <= 120, `${siteDesc?.length}字`);
  check('アプリと同じ説明ではない', !!siteDesc && siteDesc !== desc);
  check('共有の題と説明も同じ', meta(siteHtml, 'property', 'og:title') === SITE_TITLE && meta(siteHtml, 'property', 'og:description') === siteDesc);
  {
    const body = siteHtml.slice(siteHtml.indexOf('<main>')).replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, '');
    const absent = SITE_WORDS.filter((w) => !body.includes(w));
    check('同じ言葉が、本文にも入っている（頭だけに書かない）', absent.length === 0, absent.join('・'));
  }
  check('正規の住所がトップ', attr(siteHtml, /<link rel="canonical" href="([^"]*)"/) === SITE_URL);

  const siteLdRaw = attr(siteHtml, /<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  let graph = null;
  try {
    graph = JSON.parse(siteLdRaw ?? '')['@graph'];
  } catch {
    graph = null;
  }
  check('schema.org の書き方が正しい JSON', Array.isArray(graph), siteLdRaw?.slice(0, 80));
  const node = (type) => (graph ?? []).find((n) => n['@type'] === type);
  const org = node('Organization');
  const site = node('WebSite');
  const app = node('WebApplication');
  const faq = node('FAQPage');
  check('運営者（レベルサーフェス）とお問い合わせ先', org?.name === 'レベルサーフェス' && org?.email === 'kurumayose@levelsurface.net');
  check('運営者の住所は書かない', !org?.address);
  if (org?.logo) {
    const logo = await fetch(org.logo);
    check('運営者のロゴが読める', logo.status === 200, `${logo.status} ${org.logo}`);
  }
  check('サイトの名前が「車寄せナビ」で、運営者を指す', site?.name === '車寄せナビ' && site?.publisher?.['@id'] === org?.['@id']);
  check('アプリはアプリの住所を指し、料金は書かない', app?.url === APP_URL && !app?.offers);

  console.log('\n--- 紹介サイト：検索結果のアイコン ---');
  await checkSearchIcon(SITE, siteHtml, SITE_REMOTE);

  console.log('\n--- 紹介サイト：よくあるご質問 ---');
  const qa = faq?.mainEntity ?? [];
  check('ご質問が5つ', qa.length === 5, String(qa.length));
  check('施設数が入る「どの地域に…」は入れない', !qa.some((q) => q.name.includes('どの地域')));
  {
    browser ??= await chromium.launch({ channel: 'msedge' });
    const sctx = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } });
    const spage = await sctx.newPage();
    await spage.goto(`${SITE}/`, { waitUntil: 'networkidle' });
    const shown = await spage.locator('#faq details.qa').evaluateAll((els) =>
      els.map((d) => ({ q: d.querySelector('summary').textContent.trim(), a: d.querySelector('p').textContent.trim() })),
    );
    const mismatched = qa.filter((q) => {
      const s = shown.find((x) => x.q === q.name);
      return !s || s.a !== q.acceptedAnswer?.text;
    });
    check('書いたご質問と答えが、画面の文と一字一句同じ', qa.length > 0 && mismatched.length === 0, mismatched.map((q) => q.name).join(' / '));
    await sctx.close();
  }

  console.log('\n--- 紹介サイト：ページの一覧と robots.txt ---');
  const siteMap = await fetch(`${SITE}/sitemap.xml`);
  const siteMapText = await siteMap.text();
  const siteLocs = [...siteMapText.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
  check(
    `sitemap.xml が届き、トップ・利用規約・プライバシーポリシーと、ホテルのページ ${HOTELS.length}件を載せる`,
    siteMap.status === 200 &&
      JSON.stringify(siteLocs) === JSON.stringify([SITE_URL, `${SITE_URL}terms`, `${SITE_URL}privacy`, ...HOTELS.map((h) => `${SITE_URL}hotels/${h.slug}`)]),
    siteLocs.join(' '),
  );
  check('特商法の表記（/law）は一覧に載せない', !siteLocs.some((l) => l.endsWith('/law')));
  const notOpen = [];
  for (const loc of siteLocs) {
    const local = loc.replace(SITE_URL.replace(/\/$/, ''), SITE);
    const r = await fetch(local);
    if (r.status !== 200) notOpen.push(`${r.status} ${local}`);
  }
  check('一覧に載せたページがすべて開く', notOpen.length === 0, notOpen.join(' / '));
  const siteRobots = await (await fetch(`${SITE}/robots.txt`)).text();
  check('robots.txt がページの一覧を指す', siteRobots.includes(`Sitemap: ${SITE_URL}sitemap.xml`), siteRobots);
  check(
    'robots.txt が読みに来るのを止めない（止めると /law の「載せない」も読めない）',
    /User-agent:\s*\*/i.test(siteRobots) && !/^Disallow:\s*\/\S*\s*$/im.test(siteRobots),
    siteRobots,
  );

  console.log('\n--- 紹介サイト：検索に載せる範囲 ---');
  for (const [path, index] of [
    ['/', true],
    ['/terms', true],
    ['/privacy', true],
    ['/law', false],
  ]) {
    const r = await fetch(`${SITE}${path}`);
    const h = await r.text();
    const metaNoindex = /<meta name="robots" content="[^"]*noindex/.test(h);
    const headerNoindex = /noindex/.test(r.headers.get('x-robots-tag') ?? '');
    const label = index ? `${path} は検索に載せる` : `${path} は検索に載せない（ご住所が載っているため）`;
    check(`${label}（ページの指定）`, metaNoindex === !index);
    if (SITE_REMOTE) check(`${label}（配信側の見出し）`, headerNoindex === !index, r.headers.get('x-robots-tag'));
  }
} catch (e) {
  failures.push(`途中で止まった: ${e.message}`);
  console.error(e);
} finally {
  if (browser) await browser.close().catch(() => undefined);
  console.log(`\n合格 ${pass} / 不合格 ${failures.length}`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exitCode = failures.length ? 1 : 0;
}
