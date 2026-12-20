// تصدير كل المنتجات (ZIP): ملف Excel بالتفاصيل كاملة + products.json + صور كل منتج في مجلد باسم رقمه.
// وحذف جميع المنتجات للبدء من جديد (بعد التصدير فقط): غير المستخدم يُحذف نهائياً، والمرتبط بطلبات يُؤرشف.
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { UPLOAD_DIR } from './uploads.js';
import { bad } from './http.js';
import { audit } from './audit.js';

const COLORS = { yellow: 'أصفر', white: 'أبيض', rose: 'روز' };
const AVAIL = { available: 'متوفر', made_to_order: 'حسب الطلب', unavailable: 'غير متوفر' };
const LABOR = { per_gram: 'لكل جرام', per_piece: 'لكل قطعة', fixed: 'مبلغ ثابت' };
const EXPORT_KEY = 'products_exported_at';
export const DELETE_PHRASE = 'حذف جميع المنتجات';

async function allProducts(db) {
  return (await db.query(`select p.*, p.approx_weight::text, p.final_weight::text, p.labor_rate::text, p.pearl_weight::text, p.stone_weight::text,
      p.zircon_weight::text, p.bullion_weight::text, r.name as route_name,
      coalesce((select json_agg(json_build_object('path', m.path, 'kind', m.kind) order by m.sort, m.id) from product_media m where m.product_id=p.id), '[]') as media,
      (select array_agg(c.shop_name order by c.shop_name) from customers c where c.id = any(p.allowed_customer_ids)) as customers,
      (select array_agg(t.name order by t.name) from customer_tiers t where t.id = any(p.allowed_tier_ids)) as tiers
    from products p left join routes r on r.id=p.route_id where p.deleted_at is null order by p.id`)).rows;
}

const safe = (s) => String(s || '').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60) || 'منتج';

/** يبني ملف ZIP لكل المنتجات (غير المحذوفة) */
export async function buildProductsZip(db, req) {
  const rows = await allProducts(db);
  const zip = new JSZip();
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('المنتجات', { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
  ws.columns = [
    ['م', 6], ['رقم المنتج', 14], ['الاسم', 28], ['نوع القطعة', 14], ['الوصف', 36], ['العيارات', 12], ['الألوان', 16], ['المقاسات', 16],
    ['الوزن التقريبي', 12], ['الوزن النهائي', 12], ['المخزون الجاهز', 10], ['التوفر', 12], ['أجرة التصنيع', 12], ['طريقة الأجرة', 12],
    ['مسار الإنتاج', 22], ['معروض في المتجر', 10], ['خاص بعملاء', 24], ['خاص بفئات', 18], ['ألماس', 20], ['لؤلؤ (جم)', 10], ['حجر (جم)', 10],
    ['زركون (جم)', 10], ['سبائك', 12], ['عدد الصور', 9], ['مجلد الصور', 30], ['تاريخ الإضافة', 14],
  ].map(([header, width]) => ({ header, width }));
  ws.getRow(1).font = { bold: true };
  const json = [];
  let imgCount = 0, missing = 0;
  for (const [i, p] of rows.entries()) {
    const folder = `images/${safe(p.sku)}`;
    const files = [];
    for (const [k, m] of p.media.entries()) {
      const abs = path.resolve(UPLOAD_DIR, m.path);
      if (!abs.startsWith(UPLOAD_DIR + path.sep) || !fs.existsSync(abs)) { missing++; continue; }
      const name = `${folder}/${String(k + 1).padStart(2, '0')}${path.extname(abs).toLowerCase() || '.jpg'}`;
      zip.file(name, fs.readFileSync(abs));
      files.push(name);
      imgCount++;
    }
    ws.addRow([i + 1, p.sku, p.name, p.product_type, p.description || '', (p.karats || []).join('، '), (p.colors || []).map((c) => COLORS[c] || c).join('، '),
      (p.sizes || []).join('، '), p.approx_weight ? Number(p.approx_weight) : '', p.final_weight ? Number(p.final_weight) : '', p.stock_qty, AVAIL[p.availability] || p.availability,
      p.labor_rate ? Number(p.labor_rate) : '', LABOR[p.labor_method] || '', p.route_name || '', p.active ? 'نعم' : 'لا (مسودة)', (p.customers || []).join('، '),
      (p.tiers || []).join('، '), (p.diamonds || []).length ? JSON.stringify(p.diamonds) : '', p.pearl_weight ? Number(p.pearl_weight) : '', p.stone_weight ? Number(p.stone_weight) : '',
      p.zircon_weight ? Number(p.zircon_weight) : '', p.bullion_type ? `${p.bullion_type === 'bar' ? 'سبيكة' : 'عملة'} ${p.bullion_weight || ''}` : '', files.length, files.length ? folder : '',
      new Date(p.created_at).toISOString().slice(0, 10)]);
    const { media, customers, tiers, ...raw } = p;
    json.push({ ...raw, customers: customers || [], tiers: tiers || [], images: files });
  }
  zip.file('products.xlsx', await wb.xlsx.writeBuffer());
  zip.file('products.json', JSON.stringify(json, null, 2));
  zip.file('README.txt', ['\ufeff' + `تصدير منتجات مصنع AV — ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`,
    `عدد المنتجات: ${rows.length}`, `عدد الصور: ${imgCount}${missing ? ` (تعذر العثور على ${missing} صورة)` : ''}`,
    'products.xlsx: تفاصيل كل منتج في سطر، وعمود «مجلد الصور» يشير لمجلد صوره داخل images.',
    'products.json: البيانات الكاملة كما في النظام (لإعادة الاستيراد عند الحاجة).'].join('\r\n'));
  await db.query(`insert into settings(key, value) values ($1, to_jsonb(now())) on conflict (key) do update set value=excluded.value`, [EXPORT_KEY]);
  await audit(db, req, 'product.export_all', 'product', null, { products: rows.length, images: imgCount, missing });
  return { buffer: await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' }), count: rows.length };
}

/** حذف جميع المنتجات (بعد تصديرها خلال آخر 24 ساعة، وبعبارة تأكيد) */
export async function deleteAllProducts(db, req, phrase) {
  if (String(phrase || '').trim() !== DELETE_PHRASE) throw bad(`اكتب «${DELETE_PHRASE}» للتأكيد`);
  const ex = (await db.query("select (value #>> '{}')::timestamptz as at from settings where key=$1", [EXPORT_KEY])).rows[0]?.at;
  if (!ex || Date.now() - new Date(ex).getTime() > 24 * 3600e3) throw bad('صدّر المنتجات (ZIP) أولاً واحتفظ بالملف — الحذف متاح خلال 24 ساعة من آخر تصدير');
  const rows = (await db.query('select * from products where deleted_at is null order by id for update')).rows;
  let deleted = 0, archived = 0;
  const skipped = [];
  for (const p of rows) {
    const gold = Number((await db.query("select coalesce(sum(balance),0) g from gold_balances where loc_type='finished' and loc_ref=$1", [p.id])).rows[0].g);
    if (Number(p.stock_qty) > 0 || gold !== 0) { skipped.push(`${p.sku} ${p.name} (مخزون جاهز)`); continue; }
    const used = (await db.query(`select exists (select 1 from orders where product_id=$1) or exists (select 1 from labor_rates where product_id=$1)
        or exists (select 1 from inventory_items where product_id=$1)
        or exists (select 1 from gold_ledger where (from_type='finished' and from_ref=$1) or (to_type='finished' and to_ref=$1)) as used`, [p.id])).rows[0].used;
    if (used) {
      // يبقى للطلبات والفواتير القديمة، ويُغيَّر رقمه حتى يبدأ ترقيم المنتجات الجديدة من 1
      await db.query("update products set deleted_at=now(), active=false, sku='OLD-' || sku where id=$1", [p.id]);
      archived++;
    } else {
      await db.query('delete from product_media where product_id=$1', [p.id]);
      await db.query('delete from products where id=$1', [p.id]);
      deleted++;
    }
  }
  // المنتجات المؤرشفة سابقاً (حذف فردي) تأخذ نفس البادئة حتى لا تُحسب في الترقيم الجديد
  await db.query("update products set sku='OLD-' || sku where deleted_at is not null and sku not like 'OLD-%'");
  await audit(db, req, 'product.delete_all', 'product', null, { deleted, archived, skipped });
  return { deleted, archived, skipped };
}
