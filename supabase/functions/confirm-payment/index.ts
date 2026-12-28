const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json(405, { error: "POST required" });
  const stripeKey = Deno.env.get("STRIPE_SECRET_KEY");
  if (!stripeKey) return json(503, { error: "Stripe test mode is not configured in Supabase yet." });
  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const userResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: { apikey: Deno.env.get("SUPABASE_ANON_KEY")!, Authorization: req.headers.get("authorization") ?? "" },
    });
    if (!userResponse.ok) return json(401, { error: "Sign in to confirm this order." });
    const user = await userResponse.json();
    const { sessionId } = await req.json();
    if (typeof sessionId !== "string" || !sessionId.startsWith("cs_test_")) return json(400, { error: "Invalid checkout session." });
    const stripe = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
      headers: { Authorization: `Bearer ${stripeKey}` },
    });
    const session = await stripe.json();
    if (!stripe.ok || session.payment_status !== "paid" || !session.metadata?.order_id || session.metadata?.user_id !== user.id) {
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
    return json(200, { orderId, paymentStatus: "paid" });
  } catch (error) {
    console.error("confirm-payment failed", error);
    return json(500, { error: "Could not verify payment." });
  }
});
