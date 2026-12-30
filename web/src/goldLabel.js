// ملصق وزن الذهب: QR برقم القطعة (يُمسح في «مسح QR» لتتبع مراحلها) + العامل، الوزن، الرقم، العدد، الأحجار، وبداية الملاحظة
import QRCode from 'qrcode';
import { canvasToZpl, zebraSend } from './zebra.js';

const MM = 25.4;
const FONT = "'IBM Plex Sans Arabic', 'Segoe UI', Tahoma, sans-serif";
/** الملصق: التسليم «إلى العامل»؛ الاستلام المحوَّل «إلى» آخر من حُوِّل إليه؛ الاستلام بدون تحويل «من العامل» */
const recipientText = (m) => {
  if (m.dir === 'out') return m.party_name ? `إلى ${m.party_name}` : '';
  if (m.to_name) return `إلى ${m.to_name}`;
  return m.party_name ? `من ${m.party_name}` : '';
};

export const LABEL_KEY = 'gold_label_cfg';
export const loadLabelCfg = () => {
  try { return { mode: 'browser', dpi: 203, w: 50, h: 25, darkness: '', auto: true, ...JSON.parse(localStorage.getItem(LABEL_KEY) || 'null') ?? JSON.parse(localStorage.getItem('zebra_cfg') || '{}') }; } catch { return { mode: 'browser', dpi: 203, w: 50, h: 25, darkness: '', auto: true }; }
};
export const saveLabelCfg = (c) => { try { localStorage.setItem(LABEL_KEY, JSON.stringify(c)); } catch { /* ignore */ } };

/** رقم الباركود: باركود القطعة من 6 خانات (000001)، والحركات القديمة G+رقم */
export const moveCode = (m) => (m.lot ? String(m.lot).padStart(6, '0') : `G${m.no}`);
/** محتوى QR: GD- + رقم القطعة (حتى لا يلتبس برقم طلب في شاشة المسح) */
export const qrText = (m) => (m.lot ? `GD-${moveCode(m)}` : moveCode(m));
/** أول 3 كلمات من الملاحظة */
export const noteHead = (t) => { const w = String(t || '').trim().split(/\s+/).filter(Boolean); return w.slice(0, 3).join(' ') + (w.length > 3 ? '…' : ''); };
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

  // QR مربع على اليسار بوحدة عدد صحيح من النقاط (مع هامش أبيض)
  const qr = QRCode.create(qrText(m), { errorCorrectionLevel: 'M' }).modules;
  const side = Math.min(H - 2 * pad, W * 0.36);
  const unit = Math.max(1, Math.floor(side / (qr.size + 2)));
  const qs = unit * qr.size;
  const qx = Math.round(pad + unit), qy = Math.round((H - qs) / 2);
  for (let r = 0; r < qr.size; r++) for (let k = 0; k < qr.size; k++) if (qr.data[r * qr.size + k]) ctx.fillRect(qx + k * unit, qy + r * unit, unit, unit);

  // النصوص على اليمين
  const right = W - pad, tw = right - (qx + qs + 1.4 * d);
  const line = (txt, size, weight, gap = 1.2) => {
    if (!txt) return;
    ctx.font = `${weight} ${pt(size)}px ${FONT}`;
    ctx.fillText(fit(ctx, txt, tw), right, y);
    y += pt(size) * gap;
  };
  ctx.textBaseline = 'top'; ctx.direction = 'rtl'; ctx.textAlign = 'right';
  // تقسيم أجزاء على سطرين عند الحاجة
  const wrap = (parts, size, weight) => {
    ctx.font = `${weight} ${pt(size)}px ${FONT}`;
    const out = [];
    for (const x of parts) {
      const cur = out[out.length - 1];
      if (cur && ctx.measureText(`${cur} · ${x}`).width <= tw) out[out.length - 1] = `${cur} · ${x}`; else out.push(x);
    }
    return out;
  };
  const stones = [['zircon_g', 'زركون', 'g'], ['diamond_ct', 'ألماس', 'ct'], ['pearl_g', 'لؤلؤ', 'g'], ['stone_g', 'حجر', 'g']]
    .filter(([k]) => Number(m[k]) > 0).map(([k, l, u]) => `${l} ${Number(m[k])}${u}`);
  // الوزن الكبير = وزن الذهب، والأحجار ثم الإجمالي في السطر الصغير
  const small = [...wrap(stones.length ? [...stones, `الإجمالي ${Number(m.gross ?? m.weight)}g`] : [], 6.2, 600), noteHead(m.note)].filter(Boolean);
  const used = pt(7.5) * 1.2 + pt(12) * 1.1 + pt(7) * 1.25 + small.length * pt(6.2) * 1.22;
  const withDate = used + pt(5.5) <= H - 2 * pad;
  let y = pad + Math.max(0, (H - 2 * pad - used - (withDate ? pt(5.5) : 0)) / 2);
  line([recipientText(m), m.karat ? `عيار ${m.details?.karats?.length > 1 ? m.details.karats.map((k) => k.karat).join('+') : m.karat}` : null].filter(Boolean).join(' · '), 7.5, 700);
  // الوزن بخط كبير
  ctx.font = `800 ${pt(12)}px ${FONT}`;
  ctx.direction = 'ltr';
  ctx.fillText(`${Number(m.weight).toFixed(3)} g`, right, y, tw);
  ctx.direction = 'rtl';
  y += pt(12) * 1.1;
  line([m.details?.raw || (!m.lot && m.dir === 'out') ? 'خامات' : `رقم ${moveCode(m)}`, m.pieces ? `العدد ${m.pieces}` : null].filter(Boolean).join(' · '), 7, 800, 1.25);
  for (const t of small) line(t, 6.2, 600, 1.22);
  if (withDate) line(stamp(m.created_at), 5.5, 500);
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
