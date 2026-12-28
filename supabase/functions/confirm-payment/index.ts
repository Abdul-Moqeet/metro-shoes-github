const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function emailPaymentConfirmed(order: Record<string, unknown>): Promise<void> {
  const apiKey = Deno.env.get("resend_API") ?? Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("ORDER_EMAIL_FROM");
  const to = String(order.customer_email ?? "");
  if (!apiKey || !from || !to) {
    console.warn(`Order ${String(order.id)}: payment email skipped; configure Resend secrets.`);
    return;
  }
  const amount = Number(order.total_minor) / 100;
  const total = String(order.currency).toLowerCase() === "pkr"
    ? `Rs ${amount.toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : `£${amount.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const text = `Hi ${String(order.customer_name)},\n\nYour card payment for Metro Shoes order ${String(order.id)} has been received. The order is awaiting confirmation, and our team will contact you before processing.\n\nTotal: ${total}\n\nMetro Shoes`;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": `${String(order.id)}:payment-confirmed` },
      body: JSON.stringify({ from, to, subject: `Payment received for order ${String(order.id)}`, text }),
    });
    if (!response.ok) console.error(`Order ${String(order.id)}: payment email failed`, await response.text());
  } catch (error) {
    console.error(`Order ${String(order.id)}: payment email request failed`, error);
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json(405, { error: "POST required" });
  const stripeKey = Deno.env.get("stripe_key") ?? Deno.env.get("STRIPE_SECRET_KEY");
  if (!stripeKey) return json(503, { error: "Stripe test mode is not configured in Supabase yet." });
  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const { sessionId } = await req.json();
    if (typeof sessionId !== "string" || !sessionId.startsWith("cs_")) return json(400, { error: "Invalid checkout session." });
    const stripe = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
      headers: { Authorization: `Bearer ${stripeKey}` },
    });
    const session = await stripe.json();
    if (!stripe.ok || session.payment_status !== "paid" || !session.metadata?.order_id) {
      return json(409, { error: "Payment has not been confirmed yet." });
    }
    const orderId = session.metadata.order_id;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const updated = await fetch(`${supabaseUrl}/rest/v1/orders?id=eq.${encodeURIComponent(orderId)}&stripe_session_id=eq.${encodeURIComponent(sessionId)}`, {
      method: "PATCH",
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json", Prefer: "return=representation" },
      body: JSON.stringify({ payment_status: "paid" }),
    });
    if (!updated.ok) throw new Error("Order status update failed.");
    const rows = await updated.json();
    if (!rows.length) return json(404, { error: "Order not found." });
    await emailPaymentConfirmed(rows[0]);
    return json(200, { orderId, paymentStatus: "paid" });
  } catch (error) {
    console.error("confirm-payment failed", error);
    return json(500, { error: "Could not verify payment." });
  }
});
