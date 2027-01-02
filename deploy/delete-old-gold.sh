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
echo
echo "رصيد الخزنة الحالي (جم) ويصبح صفراً:"
q "select '   '||m.name||': '||b.balance::numeric(14,3) from gold_balance_totals b join materials m on m.id=b.material_id where b.loc_type='vault' and b.balance<>0 order by m.id"
echo
echo "يبقى: تسليم واستلام الذهب ($(q 'select count(*) from gd_moves') حركة)، الطلبات، العملاء وكشوفهم، الموردون، الفواتير، الألماس، أسماء الخامات."
echo
read -r -p "للمتابعة اكتب DELETE ثم Enter: " ans
ans=$(printf '%s' "$ans" | LC_ALL=C tr -cd 'A-Za-z' | tr 'a-z' 'A-Z')
[ "$ans" = "DELETE" ] || { echo "أُلغي — لم يُحذف شيء."; exit 1; }

DIR=/var/backups/goldfactory; mkdir -p "$DIR"; chmod 700 "$DIR"
F="$DIR/before-delete-old-gold-$(date +%Y%m%d-%H%M%S).dump"
docker compose exec -T db pg_dump -U goldadmin -Fc goldfactory > "$F"; chmod 600 "$F"
[ -s "$F" ] || { echo "✗ فشلت النسخة الاحتياطية — لم يُحذف شيء"; exit 1; }
echo "✓ نسخة احتياطية: $F"
docker compose exec -T db psql -U goldadmin -d goldfactory -v ON_ERROR_STOP=1 < deploy/delete-old-gold.sql
echo "✓ تم. مخزون الذهب والخامات يبدأ من الصفر، والتسليم والاستلام صار مربوط بالخزنة."
echo "  الخطوة التالية: الذهب والمخزون ← إضافة ذهب للخزنة (الرصيد الفعلي لكل عيار)."
