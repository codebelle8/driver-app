/**
 * チラシに載せる素材（QRコードと、アプリの画面画像）を作る。
 *
 *   node tools/build-flyer-kit.mjs                          両方
 *   node tools/build-flyer-kit.mjs --qr                     QRコードだけ
 *   node tools/build-flyer-kit.mjs --screens                画面画像だけ
 *
 * 書き出し先は docs/out/チラシ素材/（Git には上げない場所）。
 *
 * **QRコードの行き先は、紹介サイトの正規の住所**（site/index.html の canonical）。
 *   検索に出しているのと同じ住所にそろえる。印刷したあとでは変えられないので、
 *   短縮URLや、あとで止まるかもしれない外の仕組みは挟まない。
 *   読み取りの記録（計測用の文字）も付けない。プライバシーポリシーに
 *   「アクセス解析の仕組みを利用していません」と書いてある。
 *
 * **画面画像の決まり**（上野様への 2026-12 のご提案と同じ）
 *   * ホテルだけ。レジデンスの名前は写さない（防犯）
 *   * 地図は写さない。Google マップを印刷の広告の主役に使うことは認められていない
 *     https://about.google/brand-resource-center/products-and-services/geo-guidelines/
 *   * 詳しい進入方法は写さない。施設の例は、紹介サイトにも載せている
 *     浦安ブライトンホテルの一言だけ
 *
 * **検査用の会員で入り、最後に消す。** 右上の丸（アカウントの頭文字）は
 * 検査用の会員のものなので、写す前に隠す。右下のご意見箱の絵も、浮かんで
 * 下の文字に重なるため隠す（画面では送ればよけられるが、紙では読めないまま残る）。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

import { chromium } from 'playwright';
import QRCode from 'qrcode';
import sharp from 'sharp';

import { connect, createMember, removeMember, signInOn, skipIntro } from './lib/member.mjs';

const APP = 'https://app.kurumayosenavi.com';
const OUT = 'docs/out/チラシ素材';
const FACILITY = '浦安ブライトンホテル';
const FAVORITES = ['帝国ホテル東京', 'シャングリ・ラ ホテル 東京', FACILITY];

const only = process.argv.slice(2);
const wants = (flag) => only.length === 0 || only.includes(flag);

// --- QRコード -----------------------------------------------------------------

/** 仕上がりの一辺（mm）。まわりの余白を含む */
const QR_MM = 30;
/** まわりの余白（升の数）。規格で4升以上 */
const QUIET = 4;

async function buildQr() {
  const html = readFileSync('site/index.html', 'utf8');
  const url = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
  if (!url) throw new Error('site/index.html に正規の住所がありません');

  /* Q は、4分の1ほど汚れても読める強さ。紙に刷るので、既定の M より上げる */
  const { modules, version } = QRCode.create(url, { errorCorrectionLevel: 'Q' });
  const side = modules.size + QUIET * 2;
  const dark = [];
  for (let y = 0; y < modules.size; y++) {
    for (let x = 0; x < modules.size; x++) if (modules.get(y, x)) dark.push([x + QUIET, y + QUIET]);
  }

  /* 画像（Word などに貼る用）。升の境目がぼけないよう、升をちょうど40画素にする */
  const CELL = 40;
  const px = side * CELL;
  const raw = Buffer.alloc(px * px, 255);
  for (const [x, y] of dark) {
    for (let r = 0; r < CELL; r++) raw.fill(0, ((y * CELL + r) * px) + x * CELL, ((y * CELL + r) * px) + (x + 1) * CELL);
  }
  await sharp(raw, { raw: { width: px, height: px, channels: 1 } })
    .withMetadata({ density: Math.round(px / (QR_MM / 25.4)) })
    .png()
    .toFile(`${OUT}/QRコード/QRコード_ホームページ.png`);

  /*
    印刷所に渡す用。線の形のまま（どの大きさでもぼけない）で、墨1色（K100）。
    画面の黒（RGB）のままだと4色の重ね刷りになり、ずれると読み取りにくくなる。
  */
  const pt = (QR_MM / 25.4) * 72;
  const u = pt / side;
  const n = (v) => v.toFixed(4);
  /* 横に続く升は1本にまとめる。分けると、境目に細い白い筋が出ることがある */
  const runs = [];
  for (const [x, y] of dark) {
    const last = runs.at(-1);
    if (last && last.y === y && last.x + last.w === x) last.w++;
    else runs.push({ x, y, w: 1 });
  }
  const body =
    `0 0 0 0 k 0 0 ${n(pt)} ${n(pt)} re f\n0 0 0 1 k\n` +
    runs.map((r) => `${n(r.x * u)} ${n(pt - (r.y + 1) * u)} ${n(r.w * u)} ${n(u)} re`).join('\n') +
    '\nf\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(pt)} ${n(pt)}] /Contents 4 0 R /Resources << >> >>`,
    `<< /Length ${body.length} >>\nstream\n${body}endstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const at = objects.map((o, i) => {
    const pos = pdf.length;
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return pos;
  });
  const xref = pdf.length;
  pdf +=
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    at.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('') +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  writeFileSync(`${OUT}/QRコード/QRコード_ホームページ_印刷用.pdf`, pdf, 'latin1');

  console.log(`  QRコード  ${url}（型番 ${version}・誤り訂正 Q・${modules.size}升・画像 ${px}px）`);
}

// --- 画面画像 -----------------------------------------------------------------

/** 1画面を 390×844 で開き、4倍の細かさで撮る（1560×3376）。幅66mmで600dpi */
const VIEW = { width: 390, height: 844 };
const SCALE = 4;
const DPI = 600;

async function writeScreen(browser, png, name) {
  await sharp(png).withMetadata({ density: DPI }).png().toFile(`${OUT}/画面画像/枠なし/${name}.png`);

  /* 端末の枠（紹介サイトの .phone と同じ色と丸み）。背景は透明。影は、地の色と合わないことがあるので付けない */
  const page = await browser.newPage({ viewport: { width: 430, height: 890 }, deviceScaleFactor: SCALE });
  await page.setContent(
    `<style>html,body{margin:0;background:transparent}
      #p{display:inline-block;padding:13px;border-radius:54px;background:#0b192f;box-shadow:inset 0 0 0 2px #26344c}
      #p img{display:block;width:390px;height:844px;border-radius:42px}</style>
     <div id="p"><img src="data:image/png;base64,${png.toString('base64')}"></div>`,
  );
  await page.locator('#p img').evaluate((img) => img.decode());
  const framed = await page.locator('#p').screenshot({ omitBackground: true });
  await sharp(framed).withMetadata({ density: DPI }).png().toFile(`${OUT}/画面画像/枠あり/${name}.png`);
  await page.close();
  console.log(`  画面画像  ${name}`);
}

/**
 * 施設の例。**地図の下だけを切り出す。** 施設名から、入口の札の下まで。
 * 画面の全体を写すと、上の3分の1が地図になる。
 */
async function shootPart(page) {
  const top = await page.getByText(FACILITY, { exact: true }).last().boundingBox();
  const bottom = await page
    .getByText('１Fはバス専用、スロープを上がって２Fに車寄せ')
    .last()
    .evaluate((el) => {
      /* 札（枠線のある箱）まで上がる */
      let box = el;
      while (box && !(parseFloat(getComputedStyle(box).borderTopWidth) > 0)) box = box.parentElement;
      return (box ?? el).getBoundingClientRect().bottom;
    });
  const mapBottom = await page.evaluate(() =>
    Math.max(0, ...[...document.querySelectorAll('.gm-style')].map((m) => m.getBoundingClientRect().bottom)),
  );
  /* 施設名のすぐ上には、地図との境目のつまみがある。入れない */
  const y = Math.round(top.y) - 6;
  if (y < mapBottom) throw new Error('切り出しに地図が入ります');
  const part = await page.screenshot({ clip: { x: 0, y, width: VIEW.width, height: Math.round(bottom) + 16 - y } });
  /* 上の余白が詰まるので、同じ地の色で足して、下とそろえる */
  const bg = await sharp(part).extract({ left: 2, top: 2, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
  await sharp(part)
    .extend({ top: 10 * SCALE, background: { r: bg[0], g: bg[1], b: bg[2] } })
    .withMetadata({ density: DPI })
    .png()
    .toFile(`${OUT}/画面画像/3_車寄せの案内（部分）.png`);
  console.log('  画面画像  3_車寄せの案内（部分）');
}

async function buildScreens() {
  const conn = connect();
  const headers = conn.svc;
  /* 写してはいけない名前。公開中のレジデンスをすべて引いておく */
  const residences = await fetch(
    `${conn.url}/rest/v1/facilities?select=name,categories!inner(name)&categories.name=eq.${encodeURIComponent('レジデンス')}`,
    { headers },
  ).then((r) => r.json());
  if (!Array.isArray(residences) || residences.length === 0) throw new Error('レジデンスの一覧を引けません');

  const member = await createMember(conn, 'flyer');
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({
      viewport: VIEW,
      deviceScaleFactor: SCALE,
      isMobile: true,
      hasTouch: true,
      locale: 'ja-JP',
    });
    const page = await ctx.newPage();
    await signInOn(page, APP, member, { goto: '/' });

    const home = async () => {
      await page.goto(`${APP}/`, { waitUntil: 'networkidle' });
      await page.getByPlaceholder('施設名・よみがな・住所').first().waitFor({ state: 'attached' });
      await skipIntro(page);
    };
    /** 写す前の確かめ。レジデンスの名前と地図が、見えているところに無いこと */
    const guard = async (name) => {
      const seen = await page.evaluate(() => {
        /* 画面の中だけが流れるため、流れる箱の外へ出たもの（隠れた行）は数えない */
        const inView = (el) => {
          const r = el.getBoundingClientRect();
          if (!r.width || !r.height) return false;
          let top = Math.max(0, r.top);
          let bottom = Math.min(innerHeight, r.bottom);
          for (let box = el.parentElement; box; box = box.parentElement) {
            if (getComputedStyle(box).overflowY === 'visible') continue;
            const b = box.getBoundingClientRect();
            top = Math.max(top, b.top);
            bottom = Math.min(bottom, b.bottom);
          }
          return bottom - top > 0;
        };
        return {
          text: [...document.querySelectorAll('div,span')]
            .filter((el) => !el.children.length && inView(el))
            .map((el) => el.textContent)
            .join('\n'),
          map: [...document.querySelectorAll('.gm-style')].some(inView),
        };
      });
      const hit = residences.find((r) => seen.text.includes(r.name));
      if (hit) throw new Error(`${name}: レジデンスの名前が写ります（${hit.name}）`);
      if (seen.map) throw new Error(`${name}: 地図が写ります`);
      if (seen.text.includes('横浜14中区')) throw new Error(`${name}: 誤った住所が写ります（HTL-0197）`);
      if (seen.text.includes('現地調査前')) throw new Error(`${name}: 「現地調査前」が写ります`);
    };
    const shoot = async (name) => {
      await page.addStyleTag({
        content:
          '[aria-label="アカウントのメニュー"],[data-testid="feedback-button"],[data-testid="feedback-bubble"]{visibility:hidden !important}',
      });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(600);
      await guard(name);
      await writeScreen(browser, await page.screenshot(), name);
    };
    const openFacility = async (name) => {
      await home();
      await page.getByPlaceholder('施設名・よみがな・住所').first().fill(name);
      const hit = page.getByText(name, { exact: true }).first();
      await hit.waitFor();
      await hit.click();
      await page.getByText('保存', { exact: true }).first().waitFor();
      await page.locator('.gm-style').first().waitFor();
    };

    /* 先に3つのホテルを開いておく。「最近見たスポット」と「お気に入り」に並ぶ */
    for (const f of FAVORITES) {
      await openFacility(f);
      if (f === FACILITY) await shootPart(page);
      await page.getByText('保存', { exact: true }).first().click();
      await page.getByText('保存済み', { exact: true }).first().waitFor();
    }

    await home();
    await page.getByText(FACILITY, { exact: true }).first().waitFor();
    await shoot('1_探す');

    /*
      ホテルだけの一覧。3件目から写るように送る。2件目（HTL-0197）の住所が
      「横浜市横浜14中区」と誤って登録されているため（2026-12-18 に見つけた）。
    */
    await page.getByText('宿泊施設を探す', { exact: true }).first().click();
    const third = page.getByText('ダイワロイネットホテル 西新宿PREMIER', { exact: true }).first();
    await third.waitFor();
    await third.evaluate((el) => {
      let row = el;
      while (row && !(parseFloat(getComputedStyle(row).borderTopWidth) > 0)) row = row.parentElement;
      let box = row.parentElement;
      while (box && !(box.scrollHeight > box.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(box).overflowY)))
        box = box.parentElement;
      box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - 8;
    });
    await page.waitForTimeout(600);
    await shoot('2_ホテルの一覧');

    await home();
    await page.locator('text="お気に入り" >> visible=true').last().click();
    await page.getByText(FAVORITES[0], { exact: true }).first().waitFor();
    await page.waitForTimeout(800);
    await shoot('4_お気に入り');
  } finally {
    await browser.close();
    const gone = await removeMember(conn, member);
    console.log(gone ? '  片付け  検査用の会員を消しました' : '  片付け  検査用の会員が残っています');
    if (!gone) process.exitCode = 1;
  }
}

for (const d of ['QRコード', '画面画像/枠あり', '画面画像/枠なし']) mkdirSync(`${OUT}/${d}`, { recursive: true });
if (wants('--qr')) await buildQr();
if (wants('--screens')) await buildScreens();
