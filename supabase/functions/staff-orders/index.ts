const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

async function sendStatusEmail(order: Record<string, unknown>, oldStatus: string, newStatus: string): Promise<void> {
  const apiKey = Deno.env.get("resend_API") ?? Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("ORDER_EMAIL_FROM");
  const to = String(order.customer_email ?? "");
  if (!apiKey || !from || !to) {
    console.warn(`Order ${String(order.id)}: status email skipped; configure Resend secrets.`);
    return;
  }
  const text = `Hi ${String(order.customer_name)},\n\nYour Metro Shoes order ${String(order.id)} has been updated.\n\nPrevious status: ${oldStatus}\nNew status: ${newStatus}\n\nMetro Shoes`;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": `${String(order.id)}:status:${newStatus}` },
      body: JSON.stringify({ from, to, subject: `Order ${String(order.id)}: ${newStatus}`, text }),
    });
    if (!response.ok) console.error(`Order ${String(order.id)}: status email failed`, await response.text());
  } catch (error) {
    console.error(`Order ${String(order.id)}: status email request failed`, error);
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json(405, { error: "POST required" });
  const authorization = req.headers.get("authorization") ?? "";
  if (!authorization.startsWith("Bearer ")) return json(401, { error: "Sign in with a staff account." });
  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceHeaders = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" };

  try {
    const identityResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: { apikey: anonKey, Authorization: authorization },
    });
    if (!identityResponse.ok) return json(401, { error: "Your session expired. Sign in again." });
    const user = await identityResponse.json();
    const roleResponse = await fetch(`${supabaseUrl}/rest/v1/staff_roles?select=role&user_id=eq.${encodeURIComponent(user.id)}&limit=1`, { headers: serviceHeaders });
    if (!roleResponse.ok) throw new Error("Could not check staff role.");
    const roleRows = await roleResponse.json();
    const role = roleRows[0]?.role;
    if (!role) return json(403, { error: "This account does not have staff access." });

    const input = await req.json();
    if (input.action === "list") {
      const [ordersResponse, historyResponse] = await Promise.all([
        fetch(`${supabaseUrl}/rest/v1/orders?select=id,customer_name,customer_email,customer_mobile,address_line1,address_line2,city,postal_code,region,payment_method,payment_status,status,items,total_minor,currency,created_at&order=created_at.desc&limit=200`, { headers: serviceHeaders }),
        fetch(`${supabaseUrl}/rest/v1/order_status_history?select=order_id,old_status,new_status,changed_at&order=changed_at.desc&limit=200`, { headers: serviceHeaders }),
      ]);
      if (!ordersResponse.ok || !historyResponse.ok) throw new Error("Could not load staff orders.");
      return json(200, { role, orders: await ordersResponse.json(), history: await historyResponse.json() });
    }

    if (input.action !== "transition" || typeof input.orderId !== "string" || typeof input.status !== "string") {
      return json(400, { error: "Choose an order and a valid action." });
    }
    const existingResponse = await fetch(`${supabaseUrl}/rest/v1/orders?select=id,status,items,customer_name,customer_email,customer_mobile,address_line1,address_line2,city,postal_code,region,payment_method,payment_status,total_minor,currency&id=eq.${encodeURIComponent(input.orderId)}&limit=1`, { headers: serviceHeaders });
    if (!existingResponse.ok) throw new Error("Could not load the order.");
    const existingRows = await existingResponse.json();
    if (!existingRows.length) return json(404, { error: "Order not found." });
    const order = existingRows[0];
    const permitted = role === "administrator" ||
      (role === "order_handler" && ((order.status === "Awaiting confirmation" && ["Confirmed", "Cancelled"].includes(input.status)) || (order.status === "Confirmed" && input.status === "Cancelled") || (order.status === "Delivered" && input.status === "Return requested"))) ||
      (role === "warehouse_dispatch" && ((order.status === "Confirmed" && input.status === "Picking / packing") || (order.status === "Picking / packing" && input.status === "Dispatched") || (order.status === "Dispatched" && input.status === "Out for delivery") || (order.status === "Out for delivery" && input.status === "Delivered") || (order.status === "Return requested" && input.status === "Return received")));
    if (!permitted) return json(403, { error: "Your staff role cannot perform that order action." });
    const restock = input.status === "Return received" && input.restock === true;
    const transitionResponse = await fetch(`${supabaseUrl}/rest/v1/rpc/staff_transition_order`, {
      method: "POST", headers: serviceHeaders,
      body: JSON.stringify({ p_order_id: order.id, p_expected_status: order.status, p_new_status: input.status, p_changed_by: user.id, p_restock: restock }),
    });
    if (!transitionResponse.ok) {
      const errorBody = await transitionResponse.text();
      return json(409, { error: errorBody.includes("Order status changed") ? "Order status changed. Refresh and try again." : "That order could not be updated." });
    }
    const updatedOrder = await transitionResponse.json();
    await sendStatusEmail(updatedOrder, order.status, input.status);
    return json(200, { order: updatedOrder });
  } catch (error) {
    console.error("staff-orders failed", error);
    return json(500, { error: "The staff request could not be completed." });
  }
});
