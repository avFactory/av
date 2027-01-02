import { locale, t } from './i18n.js';

let decimals = 3;
export const setDecimals = (d) => { decimals = Number(d) || 3; };
export const fmtW = (v, d = decimals) => (v === null || v === undefined || v === '' ? '—' : Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
export const fmtMoney = (v) => (v === null || v === undefined || v === '' ? '—' : Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ' + t('ر.س'));
export const fmtDate = (v) => (v ? new Date(v).toLocaleDateString(locale(), { year: 'numeric', month: '2-digit', day: '2-digit' }) : '—');
export const fmtDT = (v) => (v ? new Date(v).toLocaleString(locale(), { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
export const fmtPct = (v) => (v === null || v === undefined ? '—' : `${Number(v).toLocaleString('en-US', { maximumFractionDigits: 5 })}%`);

/** حساب العجز بالأعداد الصحيحة (1/10000 جم) - مطابق لدالة قاعدة البيانات، والخادم هو المرجع النهائي */
const U = (v) => Math.round(Number(String(v || 0).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))) * 10000);
export function calcLoss(issued, returned, scrap, rate) {
  const i = U(issued), r = U(returned), s = U(scrap);
  const actual = i - r - s;
  const allowed = Math.round((Math.max(0, r) * Number(rate || 0)) / 100);
  const normal = Math.max(0, Math.min(actual, allowed));
  const abnormal = Math.max(0, actual - allowed);
  const gain = Math.max(0, -actual);
  const f = (x) => x / 10000;
  return { actual: f(actual), allowed: f(allowed), normal: f(normal), abnormal: f(abnormal), gain: f(gain) };
}
export const sub = (a, b) => (U(a) - U(b)) / 10000;

export const STATUS = {
  pending_review: ['بانتظار المراجعة', 'warn'], quoted: ['عرض مرسل', 'info'], approved: ['معتمد', 'info'], in_production: ['قيد التصنيع', 'gold'],
  ready: ['جاهز للتسليم', 'ok'], delivered: ['تم التسليم', 'ok'], cancelled: ['ملغي', 'muted'], rejected: ['مرفوض', 'bad'], shortage: ['النواقص', 'bad'],
};
export const CUSTODY_STATUS = { open: ['لدى العامل', 'gold'], under_review: ['تحت المراجعة', 'warn'], closed: ['مغلقة', 'ok'], reversed: ['ملغاة بحركة عكسية', 'muted'] };
export const SETTLEMENT_STATUS = { approved: ['معتمدة', 'ok'], pending_review: ['بانتظار المراجعة', 'warn'], investigating: ['قيد التحقيق', 'bad'], resolved: ['تم البت', 'ok'], reversed: ['مصححة', 'muted'] };
export const WORK_STATE = { not_started: 'لم يبدأ', in_progress: 'جارٍ العمل', paused: 'متوقف', finished: 'منتهٍ - بانتظار الاستلام' };
export const DESIGN_STATUS = { not_required: 'غير مطلوب', pending_upload: 'بانتظار التصميم', sent: 'مرسل للعميل', approved: 'معتمد', changes_requested: 'تعديل مطلوب', rejected: 'مرفوض' };
export const COLORS = { yellow: 'أصفر', white: 'أبيض', rose: 'روز' };
export const METHODS = { per_gram: 'لكل جرام', per_piece: 'لكل قطعة', fixed: 'ثابتة للطلب', manual: 'يدوية (تتطلب اعتماد)' };
export const KINDS = {
  findings_in: 'إدخال خامات',
  shortage_split: 'نقل ذهب النواقص',
  allocate: 'تخصيص من الخزنة', customer_gold_in: 'ذهب من العميل', stock_in: 'إضافة للخزنة', stock_out: 'صرف من الخزنة', issue: 'تسليم للعامل', general_issue: 'عهدة عامة للعامل', general_return: 'إرجاع عهدة عامة للخزنة',
  return: 'استلام من العامل', scrap_return: 'بقايا مستردة', normal_loss: 'عجز طبيعي', abnormal_pending: 'عجز غير طبيعي (معلق)', abnormal_loss: 'عجز غير طبيعي', month_loss_normal: 'تثبيت عجز الشهر (طبيعي)', month_loss_abnormal: 'تثبيت عجز الشهر (غير طبيعي)',
  abnormal_loss_approved: 'اعتماد عجز غير طبيعي', loss_recovered: 'مسترد بعد التحقيق', gain_pending: 'زيادة وزن', reversal: 'حركة عكسية',
  delivery: 'تسليم للعميل', partial_return: 'استلام جزئي من العامل', shortage_return: 'سحب للنواقص من العامل', to_finished_stock: 'إدخال للمخزون الجاهز', from_finished_stock: 'صرف من المخزون الجاهز', final_excess: 'فائض الوزن النهائي',
  custody_adjust: 'تعديل العهدة', custody_accept: 'قبول العامل للعهدة', custody_pending: 'عهدة بانتظار قبول العامل', findings_issue: 'صرف خامات', findings_return: 'إرجاع خامات', group_merge: 'دمج ذهب الطلب', customer_gold_payment: 'سداد ذهب من العميل',
  final_gain: 'زيادة الوزن النهائي', scrap_to_vault: 'بقايا إلى الخزنة', dealloc: 'إرجاع للخزنة', stock_adjust: 'تسوية جرد', convert_out: 'تحويل مادة (صادر)', convert_in: 'تحويل مادة (وارد)',
};
export const LOCS = {
  external: 'خارج المصنع', vault: 'الخزنة', gd: 'لدى العمال والمكائن', order: 'تحت التشغيل', worker: 'لدى العامل', scrap: 'بقايا قابلة للاسترداد', loss_normal: 'عجز طبيعي',
  loss_suspense: 'عجز تحت المراجعة', loss_abnormal: 'عجز غير طبيعي', delivered: 'مسلّم للعملاء', variance: 'فروقات', finished: 'منتجات جاهزة', findings: 'خامات المصنع', transit: 'بانتظار قبول العامل',
};

/** عناصر عرض أحجار الطلب/المنتج (الألماس واللؤلؤ والحجر والزركون) لمكوّن Kv */
export function stoneItems(o) {
  const out = (o.diamond_details || []).map((d, i, a) => [`${t('الألماس المخبري')}${a.length > 1 ? ` ${i + 1}` : ''}`, `${[d.shape, d.size, d.color, d.clarity].filter(Boolean).join(' ')} · ${Number(d.carats)} ${t('قيراط')}${d.count ? ` · ${d.count} ${t('حبة')}` : ''}`]);
  if (Number(o.pearl_weight) > 0) out.push([t('وزن اللؤلؤ'), `${Number(o.pearl_weight)} ${t('جم')}`]);
  if (Number(o.stone_weight) > 0) out.push([t('وزن الحجر'), `${Number(o.stone_weight)} ${t('جم')}`]);
  if (Number(o.zircon_weight) > 0) out.push([t('وزن الزركون'), `${Number(o.zircon_weight)} ${t('جم')}`]);
  if (o.bullion_type) out.push([o.bullion_type === 'coin' ? 'جنيهات' : 'سبائك', o.bullion_weight ? `${Number(o.bullion_weight)} جم ${o.bullion_type === 'coin' ? 'للجنيه' : 'للسبيكة'} (للقطعة الواحدة)` : '—']);
  return out;
}

export const BULLION = { bar: 'سبائك', coin: 'جنيهات' };

/** القيراط = 0.2 جرام */
export const CT_TO_G = 0.2;
/** قيراط الألماس المخبري في القطعة (من تفاصيل الألماس أو المجموع المحسوب في الخادم) */
const sumCt = (l) => l.reduce((a, d) => a + (Number(d.carats) || 0), 0);
const diamondCarats = (p) => (p?.diamond_details?.length ? sumCt(p.diamond_details)
  : Array.isArray(p?.diamonds) && p.diamonds.length && p.has_diamonds !== false ? sumCt(p.diamonds) : Number(p?.diamond_carats) || 0);
/** مكونات وزن القطعة كاملة: الذهب + الجنيه/السبيكة + اللؤلؤ + الحجر + الزركون + الألماس المخبري (بالجرام) */
export function weightParts(p) {
  const ct = diamondCarats(p);
  return [
    ['ذهب', Number(p?.final_weight || p?.approx_weight) || 0],
    [p?.bullion_type === 'bar' ? 'سبيكة' : 'جنيه', p?.bullion_type ? Number(p.bullion_weight) || 0 : 0],
    ['لؤلؤ', Number(p?.pearl_weight) || 0],
    ['حجر', Number(p?.stone_weight) || 0],
    ['زركون', Number(p?.zircon_weight) || 0],
    ['ألماس', ct * CT_TO_G, ct],
  ].filter(([, w]) => w > 0);
}
/** الوزن الإجمالي للقطعة كاملة بالجرام */
export const totalWeight = (p) => weightParts(p).reduce((a, [, w]) => a + w, 0);
