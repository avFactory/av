-- الأحجار مع كل حركة تسليم/استلام: الزركون والحجر واللؤلؤ بالجرام، والألماس بالقيراط
alter table gd_moves add column if not exists zircon_g numeric(12,3) check (zircon_g is null or zircon_g >= 0);
alter table gd_moves add column if not exists stone_g numeric(12,3) check (stone_g is null or stone_g >= 0);
alter table gd_moves add column if not exists pearl_g numeric(12,3) check (pearl_g is null or pearl_g >= 0);
alter table gd_moves add column if not exists diamond_ct numeric(12,3) check (diamond_ct is null or diamond_ct >= 0);
