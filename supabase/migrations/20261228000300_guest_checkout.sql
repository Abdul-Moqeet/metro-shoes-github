alter table public.orders alter column user_id drop not null;

insert into public.products (id, name, category, subcategory, colour, price_pkr, sale_pkr, stock, image, tag, sizes)
values
  ('SH101','Mila Block Heel','Shoes','Heels','Black',8500,null,8,'assets/products/sh101.jpg','BESTSELLER','["UK 5","UK 6","UK 7"]'::jsonb),
  ('SH102','Sol Leather Sandal','Shoes','Sandals','Tan',6200,null,4,'assets/products/sh102.jpg','NEW','["UK 4","UK 5","UK 6"]'::jsonb),
  ('SH103','Luna Evening Flat','Shoes','Flats','Ivory',7400,null,0,'assets/products/sh103.jpg','','["UK 5","UK 6"]'::jsonb),
  ('BG201','Everyday Leather Tote','Handbags','Tote','Tan',12000,null,6,'assets/products/bg201.jpg','CRAFTED','["One size"]'::jsonb),
  ('BG202','Petal Mini Clutch','Handbags','Clutch','Rose',9000,null,5,'assets/products/bg202.jpg','','["One size"]'::jsonb),
  ('AC301','Printed Silk Scarf','Accessories','Scarves','Rose',2000,1200,12,'assets/products/ac301.jpg','SALE','["One size"]'::jsonb),
  ('AC302','City Card Wallet','Accessories','Wallets','Black',3200,null,7,'assets/products/ac302.jpg','','["One size"]'::jsonb),
  ('AC303','Sculpted Hoop Earrings','Accessories','Jewellery','Ivory',4500,null,3,'assets/products/ac303.jpg','','["One size"]'::jsonb)
on conflict (id) do nothing;

create or replace function public.create_cod_order(
  p_customer_name text,
  p_customer_email text,
  p_customer_mobile text,
  p_region text,
  p_items jsonb,
  p_promo_code text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_user_id uuid := auth.uid();
  v_item jsonb;
  v_product public.products%rowtype;
  v_qty integer;
  v_size text;
  v_unit integer;
  v_subtotal numeric := 0;
  v_full_total numeric := 0;
  v_bag_min numeric;
  v_has_shoes boolean := false;
  v_has_bags boolean := false;
  v_bundle numeric := 0;
  v_loyalty_rate numeric := 0;
  v_loyalty numeric := 0;
  v_promo numeric := 0;
  v_discount numeric := 0;
  v_goods numeric := 0;
  v_delivery integer := 0;
  v_total integer := 0;
  v_spent numeric := 0;
  v_items_snapshot jsonb := '[]'::jsonb;
  v_order_id text;
begin
  if p_region is distinct from 'PK' then raise exception 'Cash on delivery is currently available in Pakistan only.'; end if;
  if length(trim(coalesce(p_customer_name, ''))) < 2 then raise exception 'Enter your name.'; end if;
  if lower(trim(coalesce(p_customer_email, ''))) !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then raise exception 'Enter a valid email address.'; end if;
  if trim(coalesce(p_customer_mobile, '')) !~ '^\+923[0-9]{9}$' then raise exception 'Enter a valid Pakistan mobile number.'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' then raise exception 'Your bag is empty or has too many lines.'; end if;
  if jsonb_array_length(p_items) < 1 or jsonb_array_length(p_items) > 20 then raise exception 'Your bag is empty or has too many lines.'; end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    v_qty := (v_item->>'qty')::integer;
    v_size := trim(coalesce(v_item->>'size', ''));
    if v_qty is null or v_qty < 1 or v_qty > 5 then raise exception 'Each item quantity must be between one and five.'; end if;
    select * into v_product from public.products where id = v_item->>'id' and active = true for update;
    if not found then raise exception 'A product is no longer available.'; end if;
    if not exists (select 1 from jsonb_array_elements_text(v_product.sizes) as s(value) where s.value = v_size) then raise exception 'A selected size is not available.'; end if;
    if v_product.stock < v_qty then raise exception 'A product has insufficient stock.'; end if;

    v_unit := coalesce(v_product.sale_pkr, v_product.price_pkr);
    v_subtotal := v_subtotal + v_unit * v_qty;
    if v_product.sale_pkr is null then v_full_total := v_full_total + v_unit * v_qty; end if;
    if v_product.category = 'Shoes' then v_has_shoes := true; end if;
    if v_product.category = 'Handbags' then
      v_has_bags := true;
      v_bag_min := least(coalesce(v_bag_min, v_unit), v_unit);
    end if;
    v_items_snapshot := v_items_snapshot || jsonb_build_array(jsonb_build_object('id',v_product.id,'size',v_size,'qty',v_qty,'unit_price_minor',v_unit*100));
    update public.products set stock = stock - v_qty, updated_at = now() where id = v_product.id;
  end loop;

  if v_has_shoes and v_has_bags then v_bundle := round(v_bag_min * 0.10, 2); end if;
  if v_user_id is not null then
    select coalesce(sum(total_minor),0) / 100.0 into v_spent
      from public.orders where user_id = v_user_id and region = 'PK' and status = 'Delivered';
  end if;
  if v_spent >= 150000 then v_loyalty_rate := 0.10;
  elsif v_spent >= 50000 then v_loyalty_rate := 0.05;
  end if;
  v_loyalty := round(greatest(0, v_full_total - v_bundle) * v_loyalty_rate, 2);
  if upper(trim(coalesce(p_promo_code,''))) = 'METRO10' then
    v_promo := round(greatest(0, v_full_total - v_bundle - v_loyalty) * 0.10, 2);
  elsif length(trim(coalesce(p_promo_code,''))) > 0 then
    raise exception 'That promo code is not valid.';
  end if;
  v_discount := least(v_bundle + v_loyalty + v_promo, round(v_full_total * 0.30, 2));
  v_goods := v_subtotal - v_discount;
  if v_goods < 5000 then v_delivery := 250;
  elsif v_goods < 10000 then v_delivery := 150;
  end if;
  v_total := round((v_goods + v_delivery + 100) * 100);
  if v_total > 5000000 then raise exception 'Cash on delivery is available up to Rs 50,000.'; end if;

  v_order_id := 'MS-' || to_char(now(), 'YYYYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,8));
  insert into public.orders(id,user_id,customer_name,customer_email,customer_mobile,region,payment_method,payment_status,status,items,total_minor,currency,promo_code)
  values(v_order_id,v_user_id,trim(p_customer_name),lower(trim(p_customer_email)),trim(p_customer_mobile),'PK','cod','cash_due','Awaiting confirmation',v_items_snapshot,v_total,'pkr',nullif(upper(trim(coalesce(p_promo_code,''))),''));

  return jsonb_build_object('order_id',v_order_id,'status','Awaiting confirmation','total_minor',v_total,'currency','pkr');
end;
$$;

revoke all on function public.create_cod_order(text,text,text,text,jsonb,text) from public;
grant execute on function public.create_cod_order(text,text,text,text,jsonb,text) to anon, authenticated;
