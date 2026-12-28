-- ربط ألماس «تسليم واستلام الذهب» بمخزون الألماس: حركات الصرف/الاستعمال/الإرجاع تشير للعامل أو المكينة وحركة الذهب
-- (بلا مفاتيح أجنبية: سجل حركات الألماس محمي من التعديل، فلا يجوز أن يغيّره حذف عامل أو حركة ذهب)
alter table stone_movements add column if not exists gd_party_id int;
alter table stone_movements add column if not exists gd_move_id int;
create index if not exists stone_movements_gd_move on stone_movements(gd_move_id) where gd_move_id is not null;
create index if not exists stone_movements_gd_party on stone_movements(gd_party_id) where gd_party_id is not null;
