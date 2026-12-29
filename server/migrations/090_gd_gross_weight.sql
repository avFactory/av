-- الوزن الإجمالي للحركة = الذهب + الزركون + الحجر + اللؤلؤ + الألماس (القيراط = 0.2 جم)
-- هو ما يُسجَّل على العامل/المكينة في الرصيد والكشف؛ والعجز الطبيعي والزيادة/النقص على الذهب فقط
alter table gd_moves add column if not exists gross numeric(12,3) generated always as (
  weight + coalesce(zircon_g, 0) + coalesce(stone_g, 0) + coalesce(pearl_g, 0) + round(coalesce(diamond_ct, 0) * 0.2, 3)
) stored;
