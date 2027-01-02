#!/usr/bin/env bash
# البدء من الصفر في مخزون الذهب (مرة واحدة): نسخة احتياطية كاملة أولاً، ثم عرض ما سيُحذف، ثم تأكيد بكتابة DELETE.
# يحذف النظام القديم للعهد وكل حركات مخزون الذهب والخامات. لا يمس «تسليم واستلام الذهب» ولا الطلبات ولا العملاء ولا الموردين.
set -euo pipefail
cd "$(dirname "$0")/.."
q() { docker compose exec -T db psql -U goldadmin -d goldfactory -Atc "$1"; }
echo "========================================================"
echo "  حذف مخزون الذهب والخامات القديم — مصنع AV"
echo "========================================================"
echo "سيُحذف:"
echo "  العهد القديمة وتسوياتها:     $(q 'select count(*) from custodies') عهدة، $(q 'select count(*) from settlements') تسوية"
echo "  سلف وإقفالات العجز القديمة:  $(q 'select (select count(*) from worker_advances)+(select count(*) from worker_loss_closings)')"
echo "  حركات مخزون الذهب:           $(q 'select count(*) from gold_ledger')"
echo "  حركات خامات المصنع:          $(q 'select count(*) from finding_moves')"
echo "  جرد الذهب:                   $(q "select count(*) from stock_counts where target='gold'")"
echo "  قيود جمل الصافي:             $(q 'select count(*) from gold_dealer_entries')"
echo "  قيود الموردين (المقدم):       $(q 'select count(*) from gold_supplier_entries')"
echo "  قيود كشوف العملاء:            $(q 'select count(*) from customer_entries') (أرصدة افتتاحية/سداد ذهب/تسويات)"
echo
echo "رصيد الخزنة الحالي (جم) ويصبح صفراً:"
q "select '   '||m.name||': '||b.balance::numeric(14,3) from gold_balance_totals b join materials m on m.id=b.material_id where b.loc_type='vault' and b.balance<>0 order by m.id"
echo
echo "يبقى: تسليم واستلام الذهب ($(q 'select count(*) from gd_moves') حركة — أرصدة العمال والمكائن كما هي)، الطلبات، الألماس،"
echo "      أسماء العملاء والموردين والجمل والخامات."
echo
read -r -p "للمتابعة اكتب DELETE ثم Enter: " ans
ans=$(printf '%s' "$ans" | LC_ALL=C tr -cd 'A-Za-z' | tr 'a-z' 'A-Z')
[ "$ans" = "DELETE" ] || { echo "أُلغي — لم يُحذف شيء."; exit 1; }

# الفواتير والمدفوعات: اختيار منفصل (الفواتير الضريبية المرسلة للزكاة يجب الاحتفاظ بها)
INV=$(q 'select count(*) from invoices'); PAY=$(q 'select count(*) from payments'); DEL_INV=no
if [ "$INV" != "0" ] || [ "$PAY" != "0" ]; then
  echo
  echo "كشوف العملاء فيها أيضاً $INV فاتورة/إشعار و $PAY دفعة نقدية."
  echo "⚠ لو هذي فواتير ضريبية حقيقية مرسلة للزكاة، لا تحذفها (يلزم الاحتفاظ بها)."
  read -r -p "لحذفها أيضاً اكتب INVOICES، أو Enter لإبقائها: " a2
  a2=$(printf '%s' "$a2" | LC_ALL=C tr -cd 'A-Za-z' | tr 'a-z' 'A-Z')
  [ "$a2" = "INVOICES" ] && DEL_INV=yes
fi

DIR=/var/backups/goldfactory; mkdir -p "$DIR"; chmod 700 "$DIR"
F="$DIR/before-delete-old-gold-$(date +%Y%m%d-%H%M%S).dump"
docker compose exec -T db pg_dump -U goldadmin -Fc goldfactory > "$F"; chmod 600 "$F"
[ -s "$F" ] || { echo "✗ فشلت النسخة الاحتياطية — لم يُحذف شيء"; exit 1; }
echo "✓ نسخة احتياطية: $F"
docker compose exec -T db psql -U goldadmin -d goldfactory -v ON_ERROR_STOP=1 < deploy/delete-old-gold.sql
[ "$DEL_INV" = "yes" ] && docker compose exec -T db psql -U goldadmin -d goldfactory -v ON_ERROR_STOP=1 < deploy/delete-invoices.sql
echo "✓ تم. مخزون الذهب والخامات وجمل الصافي والموردين وكشوف العملاء تبدأ من الصفر، والتسليم والاستلام صار مربوط بالخزنة."
echo "  الخطوة التالية: الذهب والمخزون ← إضافة ذهب للخزنة (الرصيد الفعلي لكل عيار)."
