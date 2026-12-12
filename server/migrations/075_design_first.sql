-- مرحلة التصميم 3D أول مرحلة في كل مسار يحتويها؛ بقية المراحل بنفس ترتيبها بعدها.
-- المنتج الذي لا يحتاج تصميماً ولا طباعة يُفصل من طلبه (رقم وباركود جديد) وينتقل للمرحلة الثانية.
alter table orders add column if not exists split_from text;
create index if not exists orders_split_from_idx on orders (split_from) where split_from is not null;

do $$
declare r record;
begin
  for r in
    select rs.route_id, min(rs.seq) as d
    from route_stages rs join stages s on s.id = rs.stage_id
    where s.kind = 'design'
    group by rs.route_id
    having min(rs.seq) > 1
  loop
    -- إزاحة مؤقتة لتفادي تعارض المفتاح (route_id, seq)
    update route_stages set seq = seq + 1000 where route_id = r.route_id;
    update route_stages set seq = 1 where route_id = r.route_id and seq = r.d + 1000;
    update route_stages set seq = seq - 1000 + 1 where route_id = r.route_id and seq > 1000 and seq < r.d + 1000;
    update route_stages set seq = seq - 1000 where route_id = r.route_id and seq > r.d + 1000;
  end loop;
end $$;

-- ترقيم مرحلة الطلبات الحالية حسب الترتيب الجديد (المرحلة نفسها لا تتغير)
update orders o set stage_seq = rs.seq
from route_stages rs
where rs.route_id = o.route_id and rs.stage_id = o.current_stage_id and o.stage_seq is distinct from rs.seq;
