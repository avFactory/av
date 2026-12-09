// صور صفحات الطلب للنسخ والمشاركة (واتساب): كل صفحة صورة PNG فيها ترويسة الطلب و6 منتجات بصورها.
// تُرسم على canvas في المتصفح بدون مكتبات، والصور من نفس الموقع (لا تتلوث اللوحة).
import { fileUrl } from './api.js';
import { COLORS, fmtDate, fmtW } from './format.js';

const W = 1240, PAD = 44, COLS = 3, ROWS = 2, GAP = 22, HEAD = 210;
const CELL_W = (W - PAD * 2 - GAP * (COLS - 1)) / COLS;
const IMG_H = Math.round(CELL_W * 4 / 3), INFO_H = 150, CELL_H = IMG_H + INFO_H;
const H = HEAD + ROWS * CELL_H + (ROWS - 1) * GAP + PAD + 40;
export const PER_PAGE = COLS * ROWS;
const PRIO = ['', 'مستعجل', 'مستعجل جداً'];

const load = (src) => new Promise((res) => { if (!src) return res(null); const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = src; });
const font = () => getComputedStyle(document.body).fontFamily || 'sans-serif';

function rr(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
function fit(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return text;
  let t = text; while (t && ctx.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t}…`;
}
// شارة (عيار/لون/عدد) تُرسم من اليمين لليسار، وتُرجع موضع الشارة التالية
function pill(ctx, right, y, text, dark, f) {
  ctx.font = `600 22px ${f}`;
  const w = ctx.measureText(text).width + 26;
  rr(ctx, right - w, y, w, 36, 18);
  ctx.fillStyle = dark ? '#1d1d1f' : '#fff'; ctx.fill();
  if (!dark) { ctx.strokeStyle = '#cfcac0'; ctx.lineWidth = 1.5; ctx.stroke(); }
  ctx.fillStyle = dark ? '#fff' : '#1d1d1f'; ctx.textAlign = 'center'; ctx.fillText(text, right - w / 2, y + 26);
  return right - w - 8;
}

async function page(d, items, start, pageNo, pages, logo, f) {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.direction = 'rtl';
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  // الترويسة
  if (logo) { const lh = 60, lw = logo.width * lh / logo.height; ctx.drawImage(logo, PAD, PAD - 6, lw, lh); }
  ctx.textAlign = 'right'; ctx.fillStyle = '#1d1d1f';
  ctx.font = `800 40px ${f}`; ctx.fillText(`طلب ${d.ref}`, W - PAD, PAD + 38);
  ctx.font = `500 26px ${f}`; ctx.fillStyle = '#444';
  ctx.fillText(fit(ctx, d.shop_name ? `${d.shop_name}${d.branch_name ? ` — ${d.branch_name}` : ''}` : 'طلب داخلي', W - PAD * 2 - 260), W - PAD, PAD + 84);
  ctx.font = `400 23px ${f}`; ctx.fillStyle = '#666';
  ctx.fillText(`تاريخ الطلب ${fmtDate(d.created_at)}   ·   التسليم ${fmtDate(d.due_date)}   ·   ${d.items.length} صنف · ${d.pieces} قطعة`, W - PAD, PAD + 124);
  if (pages > 1) { ctx.textAlign = 'left'; ctx.font = `700 24px ${f}`; ctx.fillStyle = '#9a7a3c'; ctx.fillText(`صفحة ${pageNo} من ${pages}`, PAD, PAD + 124); }
  ctx.fillStyle = '#1d1d1f'; ctx.fillRect(PAD, HEAD - 34, W - PAD * 2, 3);
  // المنتجات: من اليمين لليسار
  const imgs = await Promise.all(items.map((x) => load(x.thumb ? fileUrl(x.thumb, 800) : null)));
  items.forEach((x, i) => {
    const col = i % COLS, row = Math.floor(i / COLS);
    const cx = W - PAD - (col + 1) * CELL_W - col * GAP, cy = HEAD + row * (CELL_H + GAP);
    ctx.save(); rr(ctx, cx, cy, CELL_W, CELL_H, 18); ctx.fillStyle = '#faf8f4'; ctx.fill(); ctx.strokeStyle = '#d9d4c9'; ctx.lineWidth = 2; ctx.stroke(); ctx.clip();
    ctx.fillStyle = '#111'; ctx.fillRect(cx, cy, CELL_W, IMG_H);
    const im = imgs[i];
    if (im) { const s = Math.min(CELL_W / im.width, IMG_H / im.height), iw = im.width * s, ih = im.height * s; ctx.drawImage(im, cx + (CELL_W - iw) / 2, cy + (IMG_H - ih) / 2, iw, ih); }
    else { ctx.fillStyle = '#777'; ctx.font = `48px ${f}`; ctx.textAlign = 'center'; ctx.fillText('◇', cx + CELL_W / 2, cy + IMG_H / 2); }
    ctx.restore();
    // رقم المنتج
    ctx.font = `800 24px ${f}`; const no = String(start + i + 1), nw = ctx.measureText(no).width + 22;
    rr(ctx, cx + CELL_W - nw - 10, cy + 10, nw, 36, 9); ctx.fillStyle = '#fff'; ctx.fill();
    ctx.fillStyle = '#000'; ctx.textAlign = 'center'; ctx.fillText(no, cx + CELL_W - nw / 2 - 10, cy + 37);
    // البيانات
    const r = cx + CELL_W - 16, y0 = cy + IMG_H;
    ctx.textAlign = 'right'; ctx.fillStyle = '#1d1d1f'; ctx.font = `800 28px ${f}`;
    const head = `${x.product_type || x.title}${PRIO[x.priority] ? ` · ${PRIO[x.priority]}` : ''}`;
    ctx.fillText(fit(ctx, head, CELL_W - 32), r, y0 + 40);
    let nx = pill(ctx, r, y0 + 56, `عيار ${x.karat}`, false, f);
    if (x.color) nx = pill(ctx, nx, y0 + 56, COLORS[x.color] || x.color, false, f);
    pill(ctx, nx, y0 + 56, `${x.quantity} قطعة`, true, f);
    const extra = [x.title && x.title !== x.product_type && x.title, x.size && `مقاس ${x.size}`, Number(x.final_weight || x.approx_weight) && `${fmtW(x.final_weight || x.approx_weight)} جم`, x.notes].filter(Boolean).join(' · ');
    ctx.textAlign = 'right'; ctx.font = `400 21px ${f}`; ctx.fillStyle = '#666';
    ctx.fillText(fit(ctx, extra || x.order_no, CELL_W - 32), r, y0 + 128);
  });
  ctx.textAlign = 'center'; ctx.font = `400 18px ${f}`; ctx.fillStyle = '#aaa';
  ctx.fillText('avfactory.sa', W / 2, H - 22);
  return new Promise((res) => c.toBlob((b) => res(b), 'image/png'));
}

/** كل صفحات الطلب كصور PNG */
export async function orderPageImages(d) {
  await document.fonts?.ready;
  const f = font();
  const logo = await load('/logo.png');
  const pages = Math.max(1, Math.ceil(d.items.length / PER_PAGE));
  const out = [];
  for (let p = 0; p < pages; p++) {
    const blob = await page(d, d.items.slice(p * PER_PAGE, (p + 1) * PER_PAGE), p * PER_PAGE, p + 1, pages, logo, f);
    out.push({ blob, url: URL.createObjectURL(blob), name: `${d.ref}${pages > 1 ? `-${p + 1}` : ''}.png` });
  }
  return out;
}

export async function copyImage(blob) {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('المتصفح لا يدعم نسخ الصور — استخدم «مشاركة» أو «تحميل»');
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
}
