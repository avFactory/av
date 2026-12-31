#!/usr/bin/env bash
# حفظ مفتاح القراءة (نطاق الذهب) للوحة رقابة الذهب في .env على الخادم: bash /opt/av/deploy/set-gold-key.sh
# المفتاح يُكتب بدون أن يظهر على الشاشة، ولا يُحفظ في سجل الأوامر ولا في المستودع.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "ملف .env غير موجود — شغّل التثبيت أولاً"; exit 1; }
read -rsp "الصق مفتاح API الجديد (avk_… بنطاق «تسليم واستلام الذهب» فقط) ثم Enter: " KEY; echo
[[ "$KEY" =~ ^avk_[A-Za-z0-9_-]{20,}$ ]] || { echo "صيغة المفتاح غير صحيحة — لم يُحفظ شيء"; exit 1; }
sed -i '/^AV_GOLD_API_KEY=/d' .env
( umask 077; printf 'AV_GOLD_API_KEY=%s\n' "$KEY" >> .env )
chmod 600 .env
unset KEY
docker compose up -d gold-control >/dev/null
echo "✓ حُفظ المفتاح وأُعيد تشغيل لوحة رقابة الذهب — افتحها من القائمة: الإدارة ← لوحة رقابة الذهب"
