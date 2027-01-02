#!/usr/bin/env bash
# حذف بيانات النظام القديم للعهد (مرة واحدة): نسخة احتياطية كاملة أولاً، ثم عرض ما سيُحذف، ثم تأكيد بكتابة DELETE.
# لا يمس «تسليم واستلام الذهب» الجديد ولا الطلبات ولا العملاء ولا الفواتير ولا الألماس.
set -euo pipefail
cd "$(dirname "$0")/.."
q() { docker compose exec -T db psql -U goldadmin -d goldfactory -Atc "$1"; }
OLD="custody_id is not null or settlement_id is not null or batch_id is not null or worker_id is not null
  or from_type in ('order','worker','transit','loss_normal','loss_suspense','loss_abnormal','finished','delivered')
  or to_type in ('order','worker','transit','loss_normal','loss_suspense','loss_abnormal','finished','delivered')"
echo "========================================================"
echo "  حذف بيانات النظام القديم للعهد — مصنع AV"
echo "========================================================"
echo "سيُحذف:"
echo "  العهد القديمة:               $(q 'select count(*) from custodies')"
echo "  تسويات الاستلام القديمة:      $(q 'select count(*) from settlements')"
echo "  تحويلات العهد القديمة:        $(q 'select count(*) from custody_transfers')"
echo "  سلف العجز:                    $(q 'select count(*) from worker_advances')"
echo "  إقفالات عجز العمال:           $(q 'select count(*) from worker_loss_closings')"
echo "  حركات الذهب التابعة لها:      $(q "select count(*) from gold_ledger where $OLD")"
echo
echo "يبقى كما هو: تسليم واستلام الذهب الجديد ($(q 'select count(*) from gd_moves') حركة)، الطلبات، العملاء، الفواتير، الألماس."
echo "رصيد الخزنة في النظام القديم (جم): الآن $(q "select coalesce(sum(balance),0)::numeric(14,3) from gold_balance_totals where loc_type='vault'") ← بعد الحذف $(q "select coalesce(sum(case when to_type='vault' then weight else -weight end),0)::numeric(14,3) from gold_ledger where 'vault' in (from_type,to_type) and not ($OLD)")"
echo
read -r -p "للمتابعة اكتب DELETE ثم Enter: " ans
ans=$(printf '%s' "$ans" | LC_ALL=C tr -cd 'A-Za-z' | tr 'a-z' 'A-Z')
[ "$ans" = "DELETE" ] || { echo "أُلغي — لم يُحذف شيء."; exit 1; }

DIR=/var/backups/goldfactory; mkdir -p "$DIR"; chmod 700 "$DIR"
F="$DIR/before-delete-old-custody-$(date +%Y%m%d-%H%M%S).dump"
docker compose exec -T db pg_dump -U goldadmin -Fc goldfactory > "$F"; chmod 600 "$F"
[ -s "$F" ] || { echo "✗ فشلت النسخة الاحتياطية — لم يُحذف شيء"; exit 1; }
echo "✓ نسخة احتياطية: $F"
docker compose exec -T db psql -U goldadmin -d goldfactory -v ON_ERROR_STOP=1 < deploy/delete-old-custody.sql
echo "✓ تم حذف بيانات النظام القديم للعهد."
