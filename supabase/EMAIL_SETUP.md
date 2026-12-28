# Order email setup

The `place-order` Edge Function sends an order acknowledgement to the customer and a new-order notice to staff through Resend. Email failures are logged in the Supabase Edge Function logs and do not prevent the order from being placed.

Configure these Supabase Edge Function secrets before deploying the function:

- `RESEND_API_KEY`: a Resend sending API key.
- `ORDER_EMAIL_FROM`: a sender address on a domain verified in Resend, for example `Metro Shoes <orders@your-domain.example>`.
- `STAFF_ORDER_EMAIL`: the address that should receive new-order alerts.

Then deploy `place-order`. Test with an email address you control and check the inbox and Resend logs. Supabase Auth email verification is separate and uses the Auth email settings in the Supabase dashboard.

SMS notifications and email/SMS updates after later staff status changes are not implemented by this function. Those need an SMS provider and a server-side order-status update flow.
