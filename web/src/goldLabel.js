// ملصق وزن الذهب: اسم العامل، الوزن بخط كبير، العيار، المهنة، التاريخ، وباركود رقم الحركة (G + الرقم)
import { drawCode128, code128, modules } from './code128.js';
import { canvasToZpl, zebraSend } from './zebra.js';

const MM = 25.4;
const FONT = "'IBM Plex Sans Arabic', 'Segoe UI', Tahoma, sans-serif";
export const LABEL_KEY = 'gold_label_cfg';
export const loadLabelCfg = () => {
  try { return { mode: 'browser', dpi: 203, w: 50, h: 25, darkness: '', auto: true, ...JSON.parse(localStorage.getItem(LABEL_KEY) || 'null') ?? JSON.parse(localStorage.getItem('zebra_cfg') || '{}') }; } catch { return { mode: 'browser', dpi: 203, w: 50, h: 25, darkness: '', auto: true }; }
};
export const saveLabelCfg = (c) => { try { localStorage.setItem(LABEL_KEY, JSON.stringify(c)); } catch { /* ignore */ } };

/** رقم الباركود: باركود القطعة من 6 خانات (000001)، والحركات القديمة G+رقم */
export const moveCode = (m) => (m.lot ? String(m.lot).padStart(6, '0') : `G${m.no}`);
const two = (n) => String(n).padStart(2, '0');
const stamp = (d) => { const x = new Date(d); return `${two(x.getDate())}/${two(x.getMonth() + 1)}/${x.getFullYear()} ${two(x.getHours())}:${two(x.getMinutes())}`; };

function fit(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t}…`;
}

/** يرسم الملصق بحجم الطابعة الفعلي (نقاط) */
export async function drawGoldLabel(m, { dpi = 203, w = 50, h = 25 } = {}) {
  const d = dpi / MM;
  const W = Math.round(w * d), H = Math.round(h * d);
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#000';
  await document.fonts?.ready;
  const pt = (n) => (n / 72) * dpi * Math.min(1.25, Math.max(0.8, h / 25));
  const pad = 1.6 * d;
  const inner = W - 2 * pad;

  // السطر الأول: من/إلى العامل (يمين) والعيار (يسار)
  ctx.textBaseline = 'top';
  ctx.font = `700 ${pt(7.5)}px ${FONT}`;
  const who = `${m.dir === 'in' ? 'من' : m.dir === 'out' ? 'إلى' : ''} ${m.party_name || ''}`.trim();
  const kar = m.karat ? `عيار ${m.karat}` : '';
  const karW = kar ? ctx.measureText(kar).width + 1.5 * d : 0;
  ctx.direction = 'rtl'; ctx.textAlign = 'right';
  ctx.fillText(fit(ctx, who, inner - karW), W - pad, pad);
  if (kar) { ctx.textAlign = 'left'; ctx.fillText(kar, pad, pad); }
  let y = pad + pt(7.5) * 1.2;

  // الوزن بخط كبير
  ctx.direction = 'ltr'; ctx.textAlign = 'center';
  ctx.font = `800 ${pt(15)}px ${FONT}`;
  ctx.fillText(`${Number(m.weight).toFixed(3)} g`, W / 2, y);
  y += pt(15) * 1.08;

  // الباركود: عرض الوحدة عدد صحيح من النقاط حتى يُقرأ بدقة، مع هامش أبيض
  const code = moveCode(m);
  const mods = modules(code128(code)) + 20;
  const unit = Math.max(1, Math.floor(inner / mods));
  const bottomH = pt(6) * 1.25;
  const bh = Math.max(4 * d, H - y - bottomH - pad * 0.6);
  const bw = (mods - 20) * unit;
  drawCode128(ctx, code, Math.round((W - bw) / 2), Math.round(y), unit, Math.round(bh));
  y += bh + 0.4 * d;

  // السطر الأخير: الرقم · التاريخ · المهنة
  ctx.font = `600 ${pt(6)}px ${FONT}`;
  ctx.direction = 'rtl'; ctx.textAlign = 'center';
  const st = [['zircon_g', 'زركون'], ['stone_g', 'حجر'], ['pearl_g', 'لؤلؤ'], ['diamond_ct', 'ألماس']].filter(([k]) => Number(m[k]) > 0).map(([k, l]) => `${l} ${Number(m[k])}${k === 'diamond_ct' ? 'ct' : 'g'}`).join(' · ');
  const tail = [code, stamp(m.created_at), st || m.task, !st && m.pieces ? `${m.pieces} قطعة` : null].filter(Boolean).join(' · ');
  ctx.fillText(fit(ctx, tail, inner), W / 2, y);
  return c;
}

/** طباعة ملصق أو أكثر بالطريقة المحفوظة على هذا الجهاز */
export async function printGoldLabels(moves, cfg = loadLabelCfg()) {
  const size = { w: Number(cfg.w) || 50, h: Number(cfg.h) || 25 };
  if (cfg.mode === 'zebra') {
    if (!cfg.device) throw new Error('اختر طابعة Zebra من إعدادات الطباعة');
    const dark = cfg.darkness === '' || cfg.darkness == null ? null : Number(cfg.darkness);
    let zpl = '';
    for (const m of moves) zpl += canvasToZpl(await drawGoldLabel(m, { dpi: Number(cfg.dpi) || 203, ...size }), { darkness: dark });
    await zebraSend(cfg.device, zpl);
    return;
  }
  // المتصفح: صورة دقيقة (300 نقطة/بوصة) لكل ملصق في صفحة بحجم الملصق
  const imgs = [];
  for (const m of moves) imgs.push((await drawGoldLabel(m, { dpi: 300, ...size })).toDataURL('image/png'));
  const f = document.createElement('iframe');
  f.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
  document.body.appendChild(f);
  const doc = f.contentDocument;
  doc.open();
  doc.write(`<!doctype html><html><head><meta charset="utf-8"><style>@page{size:${size.w}mm ${size.h}mm;margin:0}html,body{margin:0;padding:0}
    img{display:block;width:${size.w}mm;height:${size.h}mm;page-break-after:always;break-after:page}img:last-child{page-break-after:auto;break-after:auto}</style></head>
    <body>${imgs.map((s) => `<img src="${s}">`).join('')}</body></html>`);
  doc.close();
  await Promise.all([...doc.images].map((i) => (i.complete ? null : new Promise((ok) => { i.onload = ok; i.onerror = ok; }))));
  f.contentWindow.focus();
  f.contentWindow.print();
  setTimeout(() => f.remove(), 60000);
}
