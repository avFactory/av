-- تفاصيل الأحجار مع الحركة: اللؤلؤ (خيط بالطول والوزن، وحبات بالعدد والوزن) وأصناف الألماس (الشكل والمقاس والعدد والقيراط)
alter table gd_moves add column if not exists details jsonb;
