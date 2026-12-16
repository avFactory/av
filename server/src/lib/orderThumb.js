// صورة الطلب الرئيسية: التصميم ← المرجع ← الرسم ← أي صورة للطلب ← صورة المنتج
export const orderThumb = (o = 'o') => `coalesce(
  (select f.path from order_files f where f.order_id=${o}.id and f.mime like 'image/%' and f.kind <> 'internal' order by (f.kind='design') desc, (f.kind='reference') desc, (f.kind='sketch') desc, f.id desc limit 1),
  (select pm.path from product_media pm where pm.product_id=${o}.product_id and pm.kind='image' order by pm.sort, pm.id limit 1))`;

// ما يراه العميل من ملفات طلبه: ما أُتيح له صراحةً، وصور المرجع/الرسمة (صوره هو غالباً، من واتساب)،
// ولا تظهر له أبداً الصور الداخلية لفريق 3D ولا التصاميم غير المرسلة له
export const CUSTOMER_FILE = (f = 'f') => `(${f}.customer_visible or ${f}.kind in ('reference','sketch'))`;
