/**
 * 紹介サイトの、ホテルごとのページを作る（2026-12-18、docs/19-seo.md の7段目）。
 *
 *   node tools/build-hotel-pages.mjs
 *
 *   site/hotels/<slug>.html   https://kurumayosenavi.com/hotels/<slug>
 *   site/sitemap.xml          ホテルのページの行（hotels:start 〜 hotels:end）だけを書き直す
 *   site/index.html           対応エリアの、ホテルのページの一覧（同じ印の間）だけを書き直す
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

/** 見出しの折り返しを読点のところだけに（「地下／1階です。」のように折れない） */
const phrases = (text) => text.split(/(?<=、)/).map((p) => `<span>${esc(p)}</span>`).join('');
/** 入り方の文章を、行ごとに（管理画面で打った改行は \r\n） */
const lines = (text) => text.split(/[\r\n]+/).filter((l) => l.trim());

/* ------------------------------------------------------------------------- */
/* 図                                                                        */
/* ------------------------------------------------------------------------- */

const pin = (x, y) => `<g transform="translate(${x} ${y})">
          <path class="ht-pin" d="M14 0C6.3 0 0 6.1 0 13.7 0 23.4 11.7 35.5 12.9 36.7a1.6 1.6 0 0 0 2.2 0C16.3 35.5 28 23.4 28 13.7 28 6.1 21.7 0 14 0Z"/>
          <circle class="ht-pin__hole" cx="14" cy="13.6" r="5.2"/>
        </g>`;

/**
 * 道路から、どの階へ着けるかを示す断面の図。文字は読み上げにも届くよう、同じことを本文にも書く。
 * 地図ではないので、道の形・向き・距離は表さない（図の下にもそう書く）。
 * いまは「2つの階のうち、上の階へスロープで上がる」形だけ。ほかの形が要るときに足す。
 */
function levelsSvg(levels) {
  if (levels.length !== 2 || !levels[0].go || levels[1].go) throw new Error('階の図は、上の階へ上がる形だけ');
  const [up, low] = levels;
  return `<svg class="ht-figure__svg" viewBox="0 0 400 214" aria-hidden="true" focusable="false">
        <path class="ht-ground" d="M0 190H400"/>
        <path class="ht-road" d="M0 181H52C92 181 104 93 150 93H214"/>
        <path class="ht-road-line" d="M0 181H52C92 181 104 93 150 93H214"/>
        <rect class="ht-floor ht-floor--go" x="200" y="22" width="188" height="80" rx="10"/>
        <text class="ht-floor__no ht-floor__no--go" x="222" y="76">${esc(up.floor)}</text>
        <text class="ht-floor__name ht-floor__name--go" x="280" y="70">${esc(up.name)}</text>
        <rect class="ht-floor" x="200" y="110" width="188" height="80" rx="10"/>
        <text class="ht-floor__no" x="222" y="164">${esc(low.floor)}</text>
        <text class="ht-floor__name" x="280" y="158">${esc(low.name)}</text>
        ${pin(158, 44)}
      </svg>`;
}

/**
 * 通りに面した車寄せと、建物の奥の車寄せ。下が通り、上が奥。奥へは建物の脇を回る。
 * これも地図ではない（道の形・向き・距離は表さない）。
 */
function frontBackSvg({ road, front, building, back }) {
  const box = (y, e) => `<rect class="ht-floor ht-floor--go" x="10" y="${y}" width="304" height="66" rx="10"/>
        <text class="ht-floor__no ht-floor__no--go" data-entry="${esc(e.code)}" x="30" y="${y + 47}">${esc(e.code)}</text>
        <text class="ht-floor__name ht-floor__name--go" x="72" y="${y + 28}">${esc(e.name)}</text>
        <text class="ht-floor__sub" x="72" y="${y + 54}">${esc(e.sub)}</text>
        ${pin(268, y + 14)}`;
  return `<svg class="ht-figure__svg" viewBox="0 0 400 262" aria-hidden="true" focusable="false">
        <path class="ht-road" d="M164 240V200M358 240V56Q358 42 344 42H306"/>
        <path class="ht-road-line" d="M358 222V56Q358 42 344 42H306"/>
        ${box(9, back)}
        <rect class="ht-floor" x="10" y="83" width="304" height="50" rx="10"/>
        <text class="ht-floor__name" x="162" y="115" text-anchor="middle">${esc(building)}</text>
        ${box(141, front)}
        <rect class="ht-street" x="0" y="222" width="400" height="38"/>
        <text class="ht-street__name" x="14" y="248">${esc(road)}</text>
        <path class="ht-road-line" d="M${28 + road.length * 21} 241H400"/>
      </svg>`;
}

/**
 * 車寄せは地下に1か所で、下りる入口が2か所。左右の通りから、地下の同じ車寄せへ下りる断面の図。
 * これも地図ではない（道の形・向き・距離は表さない）。
 */
function undergroundSvg({ left, right, building, stop }) {
  const sign = (e, x, anchor) => `<rect class="ht-floor ht-floor--go" x="${anchor === 'end' ? x - 36 : x}" y="14" width="36" height="36" rx="8"/>
        <text class="ht-entry-code" data-entry="${esc(e.code)}" x="${anchor === 'end' ? x - 18 : x + 18}" y="42" text-anchor="middle">${esc(e.code)}</text>
        <text class="ht-road-name" x="${x}" y="82" text-anchor="${anchor}">${esc(e.road)}</text>`;
  return `<svg class="ht-figure__svg" viewBox="0 0 400 238" aria-hidden="true" focusable="false">
        <path class="ht-ground" d="M0 120H400"/>
        <rect class="ht-floor" x="126" y="12" width="148" height="106" rx="10"/>
        <text class="ht-floor__name" x="200" y="72" text-anchor="middle">${esc(building)}</text>
        <path class="ht-road" d="M0 111H36C80 111 60 191 104 191H120M400 111H364C320 111 340 191 296 191H280"/>
        <path class="ht-road-line" d="M0 111H36C80 111 60 191 104 191H108M400 111H364C320 111 340 191 296 191H292"/>
        <rect class="ht-floor ht-floor--go" x="108" y="156" width="184" height="70" rx="10"/>
        <text class="ht-floor__name ht-floor__name--go" x="128" y="186">${esc(stop.name)}</text>
        <text class="ht-floor__sub" x="128" y="212">${esc(stop.sub)}</text>
        ${pin(246, 172)}
        ${sign(left, 8, 'start')}
        ${sign(right, 384, 'end')}
      </svg>`;
}

/**
 * 入口は1つで、昼は地下、夜は1階に着ける。通りから1階へ、途中からスロープで地下へ分かれる断面の図。
 * これも地図ではない（道の形・向き・距離は表さない）。
 */
function dayNightSvg({ road, night, day }) {
  const box = (y, time, label) => `<rect class="ht-floor ht-floor--go" x="120" y="${y}" width="268" height="72" rx="10"/>
        <text class="ht-time" x="136" y="${y + 49}">${time}</text>
        <text class="ht-floor__name ht-floor__name--go" x="184" y="${y + 43}">${esc(label)}</text>
        ${pin(346, y + 17)}`;
  return `<svg class="ht-figure__svg" viewBox="0 0 400 186" aria-hidden="true" focusable="false">
        <path class="ht-ground" d="M0 84H400"/>
        <text class="ht-road-name" x="4" y="54">${esc(road)}</text>
        <path class="ht-road" d="M0 75H124M10 75C62 75 44 150 96 150H124"/>
        <path class="ht-road-line" d="M0 75H110M24 77C60 86 46 150 96 150H110"/>
        ${box(12, '夜', night)}
        ${box(102, '昼', day)}
      </svg>`;
}

/**
 * ホテルの前の道へ、両側の通りから入れる形。来る向きで、車寄せが左右どちらになるかを矢印で示す。
 * 上がホテルなので、左から来れば左側、右から来れば右側。これも地図ではない（道の形・距離は表さない）。
 */
function twoWaysSvg({ left, right, stop }) {
  const way = (x, anchor, road, side) => `<text class="ht-road-name" x="${x}" y="192" text-anchor="${anchor}">${esc(road)}</text>
        <text class="ht-way" x="${x}" y="220" text-anchor="${anchor}">${side}</text>`;
  return `<svg class="ht-figure__svg" viewBox="0 0 400 230" aria-hidden="true" focusable="false">
        <rect class="ht-floor" x="90" y="10" width="220" height="46" rx="10"/>
        <text class="ht-floor__name" x="200" y="40" text-anchor="middle">ホテル</text>
        <rect class="ht-floor ht-floor--go" x="90" y="62" width="220" height="66" rx="10"/>
        <text class="ht-floor__name ht-floor__name--go" x="110" y="90">${esc(stop.name)}</text>
        <text class="ht-floor__sub" x="110" y="116">${esc(stop.sub)}</text>
        ${pin(264, 76)}
        <rect class="ht-street" x="0" y="136" width="400" height="28"/>
        <path class="ht-arrow" d="M16 150H150M138 142L150 150L138 158M384 150H250M262 142L250 150L262 158"/>
        ${way(16, 'start', left, '車寄せは左側')}
        ${way(384, 'end', right, '車寄せは右側')}
      </svg>`;
}

/** 図と、図の下に添える断り。`stops` は、アプリへの案内で目印を何と呼ぶか（2つ以上のとき） */
function figure(def) {
  if (def.frontBack)
    return {
      svg: frontBackSvg(def.frontBack),
      caption: '2つの車寄せの、手前と奥の関係を表した図です。道の形や向き、距離は表していません。',
      stops: '2つの車寄せ',
    };
  if (def.underground)
    return {
      svg: undergroundSvg(def.underground),
      caption: '2か所の入口から、地下の車寄せへ下りることを表した図です。道の形や向き、距離は表していません。',
      stops: '2か所の入口',
    };
  if (def.dayNight)
    return {
      svg: dayNightSvg(def.dayNight),
      caption: '昼と夜で、着ける階が変わることを表した図です。道の形や向き、距離は表していません。',
    };
  if (def.twoWays)
    return {
      svg: twoWaysSvg(def.twoWays),
      caption: '来る向きで、車寄せが左右どちらになるかを表した図です。道の形や距離は表していません。',
    };
  return { svg: levelsSvg(def.levels), caption: '階のちがいを表した図です。道の形や向きは表していません。' };
}

/* ------------------------------------------------------------------------- */
/* 入り方                                                                    */
/* ------------------------------------------------------------------------- */

const stepsHtml = (steps) => `<ol class="ht-steps">
${steps.map((s) => `        <li>\n          <h3>${esc(s.title)}</h3>\n          <p>${esc(s.text)}</p>\n        </li>`).join('\n')}
      </ol>`;

/** 来る向きごとの入り方 */
const routesHtml = (routes, pad = '') => `<dl class="ht-routes">
${routes.map((r) => `${pad}        <div>\n${pad}          <dt>${esc(r.from)}</dt>\n${pad}          <dd>${esc(r.text)}</dd>\n${pad}        </div>`).join('\n')}
${pad}      </dl>`;

const entrancesHtml = (entrances) =>
  entrances
    .map(
      (e) => `<div class="ht-entrance">
        <h3><span class="ht-entrance__code">${esc(e.code)}</span>${esc(e.name)}</h3>
        <p>${esc(e.who)}</p>
        ${routesHtml(e.routes, '  ')}
      </div>`,
    )
    .join('\n      ');

/** アプリに載せている文章を、そのまま。2か所以上なら、どの車寄せの文章かを添える */
function quoteHtml(def, entries) {
  const label = (e) => {
    const at = def.entrances?.find((x) => x.code === e.code);
    return at ? `        <p class="ht-quote__entry">${esc(`${at.code} ${at.name}`)}</p>\n` : '';
  };
  /* ひとことの文は大きく、道順のような長い文は本文と同じ大きさで */
  const long = def.entrances || entries.some((e) => e.approach_text.length > 60);
  return `<div class="ht-quote${long ? ' ht-quote--long' : ''}">
        <p class="ht-quote__label">アプリに載せている案内</p>
${entries.map((e) => `${label(e)}        <blockquote>${lines(e.approach_text).map((l) => `<p>${esc(l)}</p>`).join('')}</blockquote>`).join('\n')}
      </div>`;
}

/* ------------------------------------------------------------------------- */
/* ページ                                                                    */
/* ------------------------------------------------------------------------- */

function page(def, f) {
  const path = `/hotels/${def.slug}`;
  const url = `${SITE_URL}${path}`;
  const name = def.name ?? f.name;
  const heading = `${name}の車寄せ`;
  const title = `${heading}｜${def.titleTail}｜車寄せナビ`;
  const { region, locality, street, postal } = def.address;
  const updated = f.entries.map((e) => jstDay(e.updated_at)).sort().at(-1);
  const roofs = f.entries.filter((e) => e.is_roofed !== null);
  const fig = figure(def);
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
          alternateName: [name, f.name_en].filter((n) => n && (n !== def.officialName || !f.name_en)),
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
        <h2 id="answer">${phrases(def.answer)}</h2>
        <p>${esc(def.answerText)}</p>
      </div>
      <figure class="ht-figure">
      ${fig.svg}
        <figcaption>${esc(fig.caption)}</figcaption>
      </figure>
    </section>
  </div>

  <div class="ht-body">
    <section aria-labelledby="steps">
      <h2 id="steps">車での入り方</h2>
      ${def.entrances ? entrancesHtml(def.entrances) : def.routes ? routesHtml(def.routes) : stepsHtml(def.steps)}
      ${quoteHtml(def, f.entries)}
    </section>

    <section aria-labelledby="facts">
      <h2 id="facts">送迎の前に知っておきたいこと</h2>
      <div class="lg-table lg-table--def"><table>
        <tbody>
${facts.map(([k, v]) => `          <tr><th scope="row">${esc(k)}</th><td>${esc(v)}</td></tr>`).join('\n')}
        </tbody>
      </table></div>
      <p class="ht-source">${esc(jaDate(def.checkedOn))}に、${esc(def.sourcesFrom ?? 'ホテルの公式サイト')}（${def.sources.map(([label, href]) => `<a href="${esc(href)}" rel="noopener">${esc(label)}</a>`).join('・')}）で確かめた内容です。</p>
    </section>

    <section class="ht-app" aria-labelledby="app">
      <h2 id="app">車寄せの位置と経路は、アプリで</h2>
      <p>${
        f.entries.length > 1
          ? `${fig.stops}に、それぞれ地図の目印を立てています。行きたいほうを選んで「経路」を押すと、その位置を目的地にして、いつもの地図アプリが開きます。`
          : `${esc(def.pinAt ?? '車を着ける場所')}に、地図の目印を立てています。「経路」を押すと、その位置を目的地にして、いつもの地図アプリが開きます。`
      }インストールは要りません。</p>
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
  if (def.entrances ? def.entrances.map((e) => e.code).join() !== entries.map((e) => e.code).join() : entries.length !== 1) {
    problems.push(`${def.code} ${row.name}: 目印の数・記号・並びが、データベース（${entries.map((e) => e.code).join()}）と合わない`);
    continue;
  }
  /* 区は公式サイトの住所で数える（管理画面の区が違っていることがある） */
  const others = rows.filter((x) => x.city === def.address.locality && x.code !== row.code).length;
  pages.push({ def, name: def.name ?? row.name, html: page(def, { ...row, entries, others }) });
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
  /** 印（hotels:start 〜 hotels:end）の間だけを書き直す */
  const rewrite = (name, block) => {
    const file = join(SITE, name);
    const before = readFileSync(file, 'utf8');
    const marked = /[ \t]*<!-- hotels:start[\s\S]*?hotels:end -->/;
    if (!marked.test(before)) throw new Error(`site/${name} に、hotels:start 〜 hotels:end の印が無い`);
    const after = before.replace(marked, () => block.join(before.includes('\r\n') ? '\r\n' : '\n'));
    if (after !== before) writeFileSync(file, after);
    console.log(`site/${name}  ホテルのページ ${pages.length}件`);
  };
  rewrite('sitemap.xml', [
    '  <!-- hotels:start（tools/build-hotel-pages.mjs が書く） -->',
    ...pages.flatMap(({ def }) => ['  <url>', `    <loc>${SITE_URL}/hotels/${def.slug}</loc>`, '  </url>']),
    '  <!-- hotels:end -->',
  ]);
  rewrite('index.html', [
    '    <!-- hotels:start（tools/build-hotel-pages.mjs が書く。手で直さない） -->',
    '    <nav class="area__hotels" aria-labelledby="area-hotels">',
    '      <p id="area-hotels">車寄せの入り方を、ページで読めるホテル</p>',
    '      <ul>',
    ...pages.map(({ def, name }) => `        <li><a href="/hotels/${def.slug}">${esc(name)}の車寄せ</a></li>`),
    '      </ul>',
    '    </nav>',
    '    <!-- hotels:end -->',
  ]);
}
