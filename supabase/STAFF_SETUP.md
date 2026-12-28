# Staff dashboard setup

The Staff desk uses Supabase Auth for sign-in and `public.staff_roles` for authorization. Customer accounts do not receive staff access by default.

1. Apply `migrations/20261229000200_staff_access.sql` in the Supabase SQL Editor.
2. Create or confirm the staff login in Supabase Dashboard under Authentication > Users. The staff member can then sign in through the website's existing Sign in dialog.
3. Assign a role in SQL Editor after the Auth user exists. Replace the email with the staff account email and choose one role:

```sql
insert into public.staff_roles(user_id, role)
select id, 'administrator'
from auth.users
where lower(email) = lower('staff@example.com')
on conflict (user_id) do update set role = excluded.role;
```

Allowed roles are `order_handler`, `warehouse_dispatch`, and `administrator`. Order handlers confirm or cancel awaiting orders and record return requests. Warehouse/dispatch staff move confirmed orders through fulfilment and record received returns. Administrators can use every available transition.

4. Deploy the `staff-orders` Edge Function from `functions/staff-orders/index.ts` and make sure the project has the `staff-orders` `verify_jwt = false` setting from `config.toml`. The function validates the Supabase user token itself and checks the role before returning or changing orders.
5. Sign into the storefront with the assigned staff email and password, then open **Staff desk**.

The function uses the existing Resend secrets to email customers after staff change an order status. The dashboard asks whether a received return is resellable before restoring its stock.
