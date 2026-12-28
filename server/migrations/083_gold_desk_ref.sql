-- الاسم بالإنجليزي للعامل/المكينة، وربط الاستلام بحركة التسليم الممسوح باركودها، وربط التحويل
alter table gd_parties add column if not exists name_en text;
alter table gd_moves add column if not exists ref_id int references gd_moves(id);
