create table if not exists public.products (
  id text primary key,
  name text not null,
  category text not null,
  subcategory text not null,
  colour text not null,
  price_pkr integer not null check (price_pkr >= 0),
  sale_pkr integer check (sale_pkr is null or sale_pkr >= 0),
  stock integer not null default 0 check (stock >= 0),
  image text not null,
  tag text not null default '',
  sizes jsonb not null default '[]'::jsonb,
  active boolean not null default true,
  updated_at timestamptz not null default now()
);

create table if not exists public.orders (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete restrict,
  customer_name text not null,
  customer_email text not null,
  customer_mobile text not null,
  region text not null check (region in ('PK', 'UK')),
  payment_method text not null check (payment_method in ('stripe', 'cod')),
  payment_status text not null default 'pending',
  status text not null default 'Awaiting confirmation',
  items jsonb not null,
  total_minor integer not null check (total_minor >= 0),
  currency text not null check (currency in ('pkr', 'gbp')),
  promo_code text,
  stripe_session_id text unique,
  created_at timestamptz not null default now()
);

create or replace function public.reserve_stock(p_items jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare item jsonb; current_stock integer;
begin
  for item in select value from jsonb_array_elements(p_items) loop
    select stock into current_stock from public.products where id = item->>'id' and active = true for update;
    if current_stock is null or current_stock < (item->>'qty')::integer then
      raise exception 'insufficient_stock';
    end if;
    update public.products set stock = stock - (item->>'qty')::integer, updated_at = now() where id = item->>'id';
  end loop;
end;
$$;

create or replace function public.release_stock(p_items jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare item jsonb;
begin
  for item in select value from jsonb_array_elements(p_items) loop
    update public.products set stock = stock + (item->>'qty')::integer, updated_at = now() where id = item->>'id';
  end loop;
end;
$$;

alter table public.products enable row level security;
alter table public.orders enable row level security;

drop policy if exists "Products are visible to shoppers" on public.products;
create policy "Products are visible to shoppers"
  on public.products for select to anon, authenticated using (active = true);

revoke all on public.products from anon, authenticated;
grant select on public.products to anon, authenticated;
revoke all on public.orders from anon, authenticated;
grant select on public.orders to authenticated;
drop policy if exists "Customers can view their orders" on public.orders;
create policy "Customers can view their orders"
  on public.orders for select to authenticated using (auth.uid() = user_id);
revoke all on function public.reserve_stock(jsonb) from public, anon, authenticated;
revoke all on function public.release_stock(jsonb) from public, anon, authenticated;
grant execute on function public.reserve_stock(jsonb) to service_role;
grant execute on function public.release_stock(jsonb) to service_role;

insert into public.products (id, name, category, subcategory, colour, price_pkr, sale_pkr, stock, image, tag, sizes)
values
  ('SH101','Mila Block Heel','Shoes','Heels','Black',8500,null,8,'assets/products/sh101.jpg','BESTSELLER','["UK 5","UK 6","UK 7"]'),
  ('SH102','Sol Leather Sandal','Shoes','Sandals','Tan',6200,null,4,'assets/products/sh102.jpg','NEW','["UK 4","UK 5","UK 6"]'),
  ('SH103','Luna Evening Flat','Shoes','Flats','Ivory',7400,null,0,'assets/products/sh103.jpg','','["UK 5","UK 6"]'),
  ('BG201','Everyday Leather Tote','Handbags','Tote','Tan',12000,null,6,'assets/products/bg201.jpg','CRAFTED','["One size"]'),
  ('BG202','Petal Mini Clutch','Handbags','Clutch','Rose',9000,null,5,'assets/products/bg202.jpg','','["One size"]'),
  ('AC301','Printed Silk Scarf','Accessories','Scarves','Rose',2000,1200,12,'assets/products/ac301.jpg','SALE','["One size"]'),
  ('AC302','City Card Wallet','Accessories','Wallets','Black',3200,null,7,'assets/products/ac302.jpg','','["One size"]'),
  ('AC303','Sculpted Hoop Earrings','Accessories','Jewellery','Ivory',4500,null,3,'assets/products/ac303.jpg','','["One size"]')
on conflict (id) do update set
  name = excluded.name, category = excluded.category, subcategory = excluded.subcategory,
  colour = excluded.colour, price_pkr = excluded.price_pkr, sale_pkr = excluded.sale_pkr,
  stock = excluded.stock, image = excluded.image, tag = excluded.tag, sizes = excluded.sizes,
  active = true, updated_at = now();
