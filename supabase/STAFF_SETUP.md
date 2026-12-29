# Staff dashboard setup

The Staff desk uses Supabase Auth for sign-in and `public.staff_roles` for authorization. Customer accounts do not receive staff access by default.

1. Apply `migrations/20261229000200_staff_access.sql` and `migrations/20261229000300_staff_console.sql` in the Supabase SQL Editor.
2. Create or confirm staff logins in Supabase Dashboard under Authentication > Users. Each person must have a Metro Shoes account before they can be assigned a role.
3. Sign in with the administrator account and open **Staff desk > Team** to assign roles by account email. You can also assign the first administrator in SQL Editor after that Auth user exists. Replace the email below:

```sql
insert into public.staff_roles(user_id, role)
select id, 'administrator'
from auth.users
where lower(email) = lower('staff@example.com')
on conflict (user_id) do update set role = excluded.role;
```

Allowed roles are `order_handler`, `warehouse_dispatch`, and `administrator`. Order handlers manage order confirmation, cancellation and customer contact. Warehouse staff manage fulfilment stages and stock movements. Administrators can manage orders, stock, products, customers, promotions, tax/currency settings, staff roles and activity.

4. Deploy the `staff-orders` Edge Function from `functions/staff-orders/index.ts` and make sure the project has the `staff-orders` `verify_jwt = false` setting from `config.toml`. The function validates the Supabase user token itself and checks the role before returning or changing orders.
5. Sign into the storefront with the assigned staff email and password, then open **Staff desk**. The new Edge Function must be deployed after its source is updated. The static site deploy from GitHub does not deploy Supabase Edge Functions or apply SQL migrations.

The function uses the existing Resend secrets to email customers after staff change an order status. The dashboard asks whether a received return is resellable before restoring its stock. Product photos use an existing path such as `assets/products/sh101.jpg`; upload a file to the site repo first if you want to add a new photo.
