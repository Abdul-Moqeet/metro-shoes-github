const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function emailOrderCancelled(order: Record<string, unknown>): Promise<void> {
  const apiKey = Deno.env.get("resend_API") ?? Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("ORDER_EMAIL_FROM");
  const to = String(order.customer_email ?? "");
  if (!apiKey || !from || !to) {
    console.warn(`Order ${String(order.id)}: cancellation email skipped; configure Resend secrets.`);
    return;
  }
  const text = `Hi ${String(order.customer_name)},\n\nYour unpaid Metro Shoes checkout for order ${String(order.id)} was cancelled. Any reserved items have been released. You can place another order whenever you are ready.\n\nMetro Shoes`;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": `${String(order.id)}:cancelled` },
      body: JSON.stringify({ from, to, subject: `Order ${String(order.id)} was cancelled`, text }),
    });
    if (!response.ok) console.error(`Order ${String(order.id)}: cancellation email failed`, await response.text());
  } catch (error) {
    console.error(`Order ${String(order.id)}: cancellation email request failed`, error);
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
    const response = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
      headers: { Authorization: `Bearer ${stripeKey}` },
    });
    const session = await response.json();
    if (!response.ok || session.payment_status === "paid" || !session.metadata?.order_id) {
      return json(409, { error: "This checkout cannot be cancelled." });
    }
    if (session.status === "open") {
      const expired = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}/expire`, {
        method: "POST", headers: { Authorization: `Bearer ${stripeKey}` },
      });
      const expiredSession = await expired.json();
      if (!expired.ok) return json(409, { error: expiredSession.error?.message ?? "This checkout could not be cancelled." });
    }
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" };
    const updated = await fetch(`${supabaseUrl}/rest/v1/orders?id=eq.${encodeURIComponent(session.metadata.order_id)}&stripe_session_id=eq.${encodeURIComponent(sessionId)}&payment_status=eq.pending`, {
      method: "PATCH", headers: { ...headers, Prefer: "return=representation" },
      body: JSON.stringify({ payment_status: "cancelled", status: "Cancelled" }),
    });
    if (!updated.ok) throw new Error("Could not cancel the unpaid order.");
    const rows = await updated.json();
    if (rows.length) {
      const released = await fetch(`${supabaseUrl}/rest/v1/rpc/release_stock`, {
        method: "POST", headers, body: JSON.stringify({ p_items: rows[0].items }),
      });
      if (!released.ok) throw new Error("Could not release reserved stock.");
      await emailOrderCancelled(rows[0]);
    }
    return json(200, { cancelled: true });
  } catch (error) {
    console.error("cancel-payment failed", error);
    return json(500, { error: "Could not cancel checkout." });
  }
});
