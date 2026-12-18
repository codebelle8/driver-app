/**
 * 紹介サイトの、ホテルごとのページを作る（2026-12-18、docs/19-seo.md の7段目）。
 *
 *   node tools/build-hotel-pages.mjs
 *
 *   site/hotels/<slug>.html   https://kurumayosenavi.com/hotels/<slug>
 *   site/sitemap.xml          ホテルのページの行（hotels:start 〜 hotels:end）だけを書き直す
 *
 * 「〇〇ホテル 車寄せ」で探した人に、答えを先に見せるページ。地図・経路・写真・注意事項は
 * アプリの中だけにして、ページからアプリのその施設へ案内する。
 *
 * **できた html を手で直さない**（次に流したときに消える）。中身は tools/lib/site-hotels.mjs と
 * 管理画面、見た目は site/hotel.css（頭と足もとは規約類と同じ site/legal.css）。
 *
 * 次のときは、作らずに止まる。
 *   * 公開中のホテルでない（レジデンスは、住まいの入口を誰でも見られる形で出さない）
 *   * 入り方の文章が、説明を書いたときから変わった（説明が合わなくなっているおそれ）
 *   * 「現地調査前です」のまま
 *
 * データベースからは、ページに出す列だけを読む。内部メモや位置の数字は読まない。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { connect } from './lib/member.mjs';
import { HOTELS } from './lib/site-hotels.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = join(ROOT, 'site');
const SITE_URL = 'https://kurumayosenavi.com';
const APP_URL = 'https://app.kurumayosenavi.com/';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 2026-12-18 → 2026年12月18日 */
const jaDate = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${y}年${m}月${d}日`;
};
/** データベースの時刻（世界標準時）を、日本の日付に */
const jstDay = (ts) => new Date(new Date(ts).getTime() + 9 * 3600_000).toISOString().slice(0, 10);

/* ------------------------------------------------------------------------- */
/* 階の図                                                                    */
/* ------------------------------------------------------------------------- */

/**
 * 道路から、どの階へ着けるかを示す断面の図。文字は読み上げにも届くよう、同じことを本文にも書く。
 * 地図ではないので、道の形・向き・距離は表さない（図の下にもそう書く）。
 * いまは「2つの階のうち、上の階へスロープで上がる」形だけ。ほかの形が要るときに足す。
 */
function levelsSvg(levels) {
  if (levels.length !== 2 || !levels[0].go || levels[1].go) throw new Error('階の図は、上の階へ上がる形だけ');
  const [up, low] = levels;
  return `<svg class="ht-levels__svg" viewBox="0 0 400 214" aria-hidden="true" focusable="false">
        <path class="ht-ground" d="M0 190H400"/>
        <path class="ht-road" d="M0 181H52C92 181 104 93 150 93H214"/>
        <path class="ht-road-line" d="M0 181H52C92 181 104 93 150 93H214"/>
        <rect class="ht-floor ht-floor--go" x="200" y="22" width="188" height="80" rx="10"/>
        <text class="ht-floor__no ht-floor__no--go" x="222" y="76">${esc(up.floor)}</text>
        <text class="ht-floor__name ht-floor__name--go" x="280" y="70">${esc(up.name)}</text>
        <rect class="ht-floor" x="200" y="110" width="188" height="80" rx="10"/>
        <text class="ht-floor__no" x="222" y="164">${esc(low.floor)}</text>
        <text class="ht-floor__name" x="280" y="158">${esc(low.name)}</text>
        <g transform="translate(158 44)">
          <path class="ht-pin" d="M14 0C6.3 0 0 6.1 0 13.7 0 23.4 11.7 35.5 12.9 36.7a1.6 1.6 0 0 0 2.2 0C16.3 35.5 28 23.4 28 13.7 28 6.1 21.7 0 14 0Z"/>
          <circle class="ht-pin__hole" cx="14" cy="13.6" r="5.2"/>
        </g>
      </svg>`;
}

/* ------------------------------------------------------------------------- */
/* ページ                                                                    */
/* ------------------------------------------------------------------------- */

function page(def, f) {
  const path = `/hotels/${def.slug}`;
  const url = `${SITE_URL}${path}`;
  const heading = `${f.name}の車寄せ`;
  const title = `${heading}｜${def.titleTail}｜車寄せナビ`;
  const { region, locality, street, postal } = def.address;
  const updated = f.entries.map((e) => jstDay(e.updated_at)).sort().at(-1);
  const roofs = f.entries.filter((e) => e.is_roofed !== null);
  const facts = [
    ['正式な名前', def.officialName],
    ['所在地', `${region}${locality}${street}`],
    ...def.facts,
    /* 屋根は、管理画面に入っているときだけ。入っていなければ行ごと出さない */
    ...(roofs.length === f.entries.length
      ? [['車寄せの屋根', roofs.every((e) => e.is_roofed) ? 'あり' : roofs.some((e) => e.is_roofed) ? '入口によって異なる' : 'なし']]
      : []),
  ];

  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebPage',
        '@id': `${url}#webpage`,
        url,
        name: title,
        description: def.description,
        inLanguage: 'ja',
        dateModified: [updated, def.checkedOn].sort().at(-1),
        isPartOf: { '@id': `${SITE_URL}/#website` },
        publisher: { '@id': `${SITE_URL}/#organization` },
        breadcrumb: { '@id': `${url}#breadcrumb` },
        about: {
          '@type': 'Hotel',
          name: def.officialName,
          alternateName: f.name_en ? [f.name, f.name_en] : [f.name],
          url: def.officialUrl,
          address: {
            '@type': 'PostalAddress',
            addressCountry: 'JP',
            postalCode: postal,
            addressRegion: region,
            addressLocality: locality,
            streetAddress: street,
          },
        },
      },
      {
        '@type': 'BreadcrumbList',
        '@id': `${url}#breadcrumb`,
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: '車寄せナビ', item: `${SITE_URL}/` },
          { '@type': 'ListItem', position: 2, name: heading, item: url },
        ],
      },
    ],
  };

  return `<!doctype html>
<!--
  このページは tools/build-hotel-pages.mjs が作ったもの。手で直さない。
  中身を直したら、node tools/build-hotel-pages.mjs を流し直す。
-->
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="description" content="${esc(def.description)}">
<meta name="theme-color" content="#0B192F">
<link rel="canonical" href="${url}">

<meta property="og:type" content="article">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(def.description)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${SITE_URL}/assets/og.jpg">
<meta name="twitter:card" content="summary_large_image">

<script type="application/ld+json">
${JSON.stringify(ld, null, 2).replace(/</g, '\\u003c')}
</script>

<link rel="icon" href="/assets/brand/icon.png">
<link rel="apple-touch-icon" href="/assets/brand/icon.png">

<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@600&family=Noto+Sans+JP:wght@400;700&family=Zen+Kaku+Gothic+New:wght@700&display=swap">
<link rel="stylesheet" href="/legal.css">
<link rel="stylesheet" href="/hotel.css">
<script src="/legal.js" defer></script>
</head>
<body>

<a class="skip-link" href="#main">本文へ移動</a>

<header class="lg-header">
  <a class="lg-header__logo" href="/" aria-label="車寄せナビ トップへ">
    <img src="/assets/brand/logo.png" alt="車寄せナビ Driver Entrance Navi" width="470" height="160">
  </a>
  <a class="lg-pill" href="${APP_URL}">アプリを開く<span class="lg-pill__arrow" aria-hidden="true"></span></a>
</header>

<main id="main" class="lg-main">
  <div class="ht-top">
    <nav class="ht-crumbs" aria-label="いまいる場所">
      <ol>
        <li><a href="/">車寄せナビ</a></li>
        <li aria-current="page">${esc(heading)}</li>
      </ol>
    </nav>
    <p class="ht-place">${esc(`${region}${locality}`)}</p>
    <h1>${esc(heading)}</h1>

    <section class="ht-answer" aria-labelledby="answer">
      <div class="ht-answer__text">
        <h2 id="answer">${esc(def.answer)}</h2>
        <p>${esc(def.answerText)}</p>
      </div>
      <figure class="ht-levels">
      ${levelsSvg(def.levels)}
        <figcaption>階のちがいを表した図です。道の形や向きは表していません。</figcaption>
      </figure>
    </section>
  </div>

  <div class="ht-body">
    <section aria-labelledby="steps">
      <h2 id="steps">車での入り方</h2>
      <ol class="ht-steps">
${def.steps.map((s) => `        <li>\n          <h3>${esc(s.title)}</h3>\n          <p>${esc(s.text)}</p>\n        </li>`).join('\n')}
      </ol>
      <div class="ht-quote">
        <p class="ht-quote__label">アプリに載せている案内</p>
${f.entries.map((e) => `        <blockquote>${e.approach_text.split(/\n+/).map((l) => `<p>${esc(l)}</p>`).join('')}</blockquote>`).join('\n')}
      </div>
    </section>

    <section aria-labelledby="facts">
      <h2 id="facts">送迎の前に知っておきたいこと</h2>
      <div class="lg-table lg-table--def"><table>
        <tbody>
${facts.map(([k, v]) => `          <tr><th scope="row">${esc(k)}</th><td>${esc(v)}</td></tr>`).join('\n')}
        </tbody>
      </table></div>
      <p class="ht-source">${esc(jaDate(def.checkedOn))}に、ホテルの公式サイト（${def.sources.map(([label, href]) => `<a href="${esc(href)}" rel="noopener">${esc(label)}</a>`).join('・')}）で確かめた内容です。</p>
    </section>

    <section class="ht-app" aria-labelledby="app">
      <h2 id="app">車寄せの位置と経路は、アプリで</h2>
      <p>車を着ける場所に、地図の目印を立てています。「経路」を押すと、その位置を目的地にして、いつもの地図アプリが開きます。インストールは要りません。</p>
      <a class="lg-pill ht-app__button" href="${APP_URL}facility/${f.id}">アプリで車寄せを見る<span class="lg-pill__arrow" aria-hidden="true"></span></a>
      <p class="ht-app__note">ご利用には会員登録が必要です。${f.others > 0 ? `${esc(locality)}のホテルは、このほかに${f.others}件を載せています。` : ''}</p>
    </section>

    <section class="ht-notes" aria-labelledby="notes">
      <h2 id="notes">このページについて</h2>
      <ul>
        <li>入り方の情報は、${esc(jaDate(updated))}に更新したものです。工事や催しで変わることがあります。現地の標識と、係の方の案内に従ってください。</li>
        <li>入り方が変わっていたら、アプリの「情報提供」からお知らせください。運営が確かめて、案内に反映します。</li>
        <li>車寄せナビが作ったページで、ホテルが運営するものではありません。ご予約やお問い合わせは、<a href="${esc(def.officialUrl)}" rel="noopener">ホテルの公式サイト</a>へお願いします。</li>
      </ul>
    </section>
  </div>
</main>

<footer class="lg-footer">
  <div class="lg-footer__inner">
    <img class="lg-footer__logo" src="/assets/brand/logo-white.png" alt="車寄せナビ Driver Entrance Navi" width="470" height="160" loading="lazy">
    <nav aria-label="サイト内">
      <ul class="lg-footer__nav">
        <li><a href="/">車寄せナビ トップ</a></li>
        <li><a href="/#features">できること</a></li>
        <li><a href="/#area">対応エリア</a></li>
        <li><a href="/terms">利用規約</a></li>
        <li><a href="/privacy">プライバシーポリシー</a></li>
        <li><a href="/law">特定商取引法に基づく表記</a></li>
        <li><a href="${APP_URL}">アプリを開く</a></li>
      </ul>
    </nav>
    <p class="lg-footer__copy">© 2026 車寄せナビ</p>
  </div>
</footer>

</body>
</html>
`;
}

/* ------------------------------------------------------------------------- */

const { url: api, svc } = connect();
const r = await fetch(
  `${api}/rest/v1/facilities?select=id,code,name,name_en,city,categories!inner(name),entry_points(code,is_active,is_roofed,sort_order,approach_text,updated_at)` +
    '&status=eq.published&categories.name=eq.ホテル&order=code&limit=1000',
  { headers: svc },
);
const rows = await r.json();
if (!r.ok || !Array.isArray(rows)) throw new Error(`施設を読めません: ${JSON.stringify(rows).slice(0, 200)}`);

const problems = [];
const pages = [];
for (const def of HOTELS) {
  const row = rows.find((x) => x.code === def.code);
  if (!row) {
    problems.push(`${def.code}: 公開中のホテルに見つからない`);
    continue;
  }
  const entries = row.entry_points.filter((e) => e.is_active).sort((a, b) => a.sort_order - b.sort_order);
  const now = Object.fromEntries(entries.map((e) => [e.code, e.approach_text]));
  if (entries.length === 0 || entries.some((e) => !e.approach_text || e.approach_text.includes('現地調査前'))) {
    problems.push(`${def.code} ${row.name}: 入り方の文章がそろっていない`);
    continue;
  }
  if (JSON.stringify(now) !== JSON.stringify(def.approach)) {
    problems.push(`${def.code} ${row.name}: 入り方の文章が変わっている。説明を読み直して、site-hotels.mjs の approach を直す\n    いま: ${JSON.stringify(now)}`);
    continue;
  }
  const others = rows.filter((x) => x.city === row.city && x.code !== row.code).length;
  pages.push({ def, html: page(def, { ...row, entries, others }) });
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exitCode = 1;
} else {
  mkdirSync(join(SITE, 'hotels'), { recursive: true });
  for (const { def, html } of pages) {
    writeFileSync(join(SITE, 'hotels', `${def.slug}.html`), html);
    console.log(`site/hotels/${def.slug}.html  ${def.officialName}`);
  }
  const file = join(SITE, 'sitemap.xml');
  const before = readFileSync(file, 'utf8');
  const nl = before.includes('\r\n') ? '\r\n' : '\n';
  const block = [
    '  <!-- hotels:start（tools/build-hotel-pages.mjs が書く） -->',
    ...pages.flatMap(({ def }) => ['  <url>', `    <loc>${SITE_URL}/hotels/${def.slug}</loc>`, '  </url>']),
    '  <!-- hotels:end -->',
  ].join(nl);
  const marked = /[ \t]*<!-- hotels:start[\s\S]*?hotels:end -->/;
  const after = marked.test(before) ? before.replace(marked, block) : before.replace('</urlset>', `${block}${nl}</urlset>`);
  if (after !== before) writeFileSync(file, after);
  console.log(`site/sitemap.xml  ホテルのページ ${pages.length}件`);
}
