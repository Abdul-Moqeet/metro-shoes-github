const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const base = () => `${Deno.env.get("SUPABASE_URL")}/rest/v1`;
const serviceKey = () => Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const serviceHeaders = () => ({ apikey: serviceKey(), Authorization: `Bearer ${serviceKey()}`, "Content-Type": "application/json", Prefer: "return=representation" });
async function db(path: string, init: RequestInit = {}) {
  const response = await fetch(`${base()}/${path}`, { ...init, headers: { ...serviceHeaders(), ...(init.headers || {}) } });
  const text = await response.text();
  if (!response.ok) throw new Error(text || `Database request failed (${response.status}).`);
  return text ? JSON.parse(text) : null;
}
async function audit(userId: string, action: string, details: Record<string, unknown> = {}) {
  await db("staff_activity", { method: "POST", body: JSON.stringify({ staff_user_id: userId, action, details }) });
}
async function sendStatusEmail(order: Record<string, unknown>, oldStatus: string, newStatus: string): Promise<void> {
  const apiKey = Deno.env.get("resend_API") ?? Deno.env.get("RESEND_API_KEY"), from = Deno.env.get("ORDER_EMAIL_FROM"), to = String(order.customer_email ?? "");
  if (!apiKey || !from || !to) return;
  try { await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": `${String(order.id)}:status:${newStatus}` }, body: JSON.stringify({ from, to, subject: `Order ${String(order.id)}: ${newStatus}`, text: `Hi ${String(order.customer_name)},\n\nYour Metro Shoes order ${String(order.id)} has been updated.\n\nPrevious status: ${oldStatus}\nNew status: ${newStatus}\n\nMetro Shoes` }) }); } catch (error) { console.error("Status email request failed", error); }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json(405, { error: "POST required" });
  const authorization = req.headers.get("authorization") ?? "";
  if (!authorization.startsWith("Bearer ")) return json(401, { error: "Sign in with a staff account." });
  try {
    const identity = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, { headers: { apikey: Deno.env.get("SUPABASE_ANON_KEY")!, Authorization: authorization } });
    if (!identity.ok) return json(401, { error: "Your session expired. Sign in again." });
    const user = await identity.json();
    const roles = await db(`staff_roles?select=role&user_id=eq.${encodeURIComponent(user.id)}&limit=1`);
    const role = roles[0]?.role;
    if (!role) return json(403, { error: "This account does not have staff access." });
    const input = await req.json();
    const admin = role === "administrator", orderHandler = role === "order_handler", warehouse = role === "warehouse_dispatch";

    if (input.action === "list") {
      const [orders, history, products, movements, contacts, settings, promotions, activity] = await Promise.all([
        db("orders?select=id,customer_name,customer_email,customer_mobile,address_line1,address_line2,city,postal_code,region,payment_method,payment_status,status,items,total_minor,currency,created_at&order=created_at.desc&limit=500"),
        db("order_status_history?select=order_id,old_status,new_status,changed_at&order=changed_at.desc&limit=300"),
        (admin || warehouse) ? db("products?select=id,name,category,subcategory,colour,price_pkr,sale_pkr,stock,image,tag,sizes,active,updated_at&order=name.asc") : Promise.resolve([]),
        (admin || warehouse) ? db("stock_movements?select=id,product_id,change,reason,note,created_at&order=created_at.desc&limit=300") : Promise.resolve([]),
        (admin || orderHandler) ? db("order_contact_log?select=id,order_id,method,note,outcome,created_at&order=created_at.desc&limit=300") : Promise.resolve([]),
        admin ? db("store_settings?select=setting_key,setting_value,updated_at") : Promise.resolve([]),
        admin ? db("promotion_codes?select=code,discount_type,amount,minimum_spend,use_limit,per_customer_limit,starts_at,ends_at,active,updated_at&order=code.asc") : Promise.resolve([]),
        admin ? db("staff_activity?select=id,action,details,created_at&order=created_at.desc&limit=200") : Promise.resolve([]),
      ]);
      return json(200, { role, orders, history, products, movements, contacts, settings, promotions, activity });
    }

    if (input.action === "staff_users") {
      if (!admin) return json(403, { error: "Only an administrator can manage staff access." });
      const [authResponse, assigned] = await Promise.all([
        fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/admin/users?page=1&per_page=1000`, { headers: { apikey: serviceKey(), Authorization: `Bearer ${serviceKey()}` } }),
        db("staff_roles?select=user_id,role,created_at&order=created_at.asc"),
      ]);
      if (!authResponse.ok) throw new Error("Could not read account list.");
      const accountData = await authResponse.json(), accounts = accountData.users ?? accountData;
      const emailById = new Map(accounts.map((a: { id: string; email?: string }) => [a.id, a.email || ""]));
      return json(200, { users: assigned.map((row: { user_id: string; role: string; created_at: string }) => ({ user_id: row.user_id, email: emailById.get(row.user_id) || "Account email unavailable", role: row.role, created_at: row.created_at })) });
    }

    if (input.action === "set_staff_role") {
      if (!admin) return json(403, { error: "Only an administrator can manage staff access." });
      const email = String(input.email || "").trim().toLowerCase(), nextRole = String(input.role || "");
      if (!email || !["administrator", "order_handler", "warehouse_dispatch", "none"].includes(nextRole)) return json(400, { error: "Enter an account email and choose a role." });
      const authResponse = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/admin/users?page=1&per_page=1000`, { headers: { apikey: serviceKey(), Authorization: `Bearer ${serviceKey()}` } });
      if (!authResponse.ok) throw new Error("Could not read account list.");
      const accountData = await authResponse.json(), accounts = accountData.users ?? accountData;
      const target = accounts.find((a: { email?: string }) => String(a.email || "").toLowerCase() === email);
      if (!target) return json(404, { error: "No Metro account found for that email. Ask the person to create an account first." });
      if (nextRole === "none") await db(`staff_roles?user_id=eq.${encodeURIComponent(target.id)}`, { method: "DELETE" });
      else await db("staff_roles?on_conflict=user_id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ user_id: target.id, role: nextRole }) });
      await audit(user.id, "staff_role_changed", { target_user_id: target.id, role: nextRole });
      return json(200, { ok: true });
    }

    if (input.action === "transition") {
      if (!(admin || orderHandler || warehouse) || typeof input.orderId !== "string" || typeof input.status !== "string") return json(400, { error: "Choose an order and a valid action." });
      const rows = await db(`orders?select=id,status,items,customer_name,customer_email,customer_mobile,address_line1,address_line2,city,postal_code,region,payment_method,payment_status,total_minor,currency&id=eq.${encodeURIComponent(input.orderId)}&limit=1`);
      const order = rows[0]; if (!order) return json(404, { error: "Order not found." });
      const allowed = admin || (orderHandler && ((order.status === "Awaiting confirmation" && ["Confirmed", "Cancelled"].includes(input.status)) || (order.status === "Confirmed" && input.status === "Cancelled") || (order.status === "Delivered" && input.status === "Return requested"))) || (warehouse && ((order.status === "Confirmed" && input.status === "Picking / packing") || (order.status === "Picking / packing" && input.status === "Dispatched") || (order.status === "Dispatched" && input.status === "Out for delivery") || (order.status === "Out for delivery" && input.status === "Delivered") || (order.status === "Return requested" && input.status === "Return received")));
      if (!allowed) return json(403, { error: "Your staff role cannot perform that order action." });
      const updated = await db("rpc/staff_transition_order", { method: "POST", body: JSON.stringify({ p_order_id: order.id, p_expected_status: order.status, p_new_status: input.status, p_changed_by: user.id, p_restock: input.status === "Return received" && input.restock === true }) });
      await audit(user.id, "order_status_changed", { order_id: order.id, from: order.status, to: input.status });
      await sendStatusEmail(updated, order.status, input.status);
      return json(200, { order: updated });
    }

    if (input.action === "save_product") {
      if (!admin) return json(403, { error: "Only an administrator can edit products." });
      const p = input.product ?? {};
      if (!p.id || !p.name || !p.category || !p.subcategory || !p.colour || !p.image || !Array.isArray(p.sizes) || Number(p.price_pkr) < 0) return json(400, { error: "Complete the required product fields." });
      const saved = await db("products?on_conflict=id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=representation" }, body: JSON.stringify({ id: String(p.id).trim(), name: String(p.name).trim(), category: String(p.category).trim(), subcategory: String(p.subcategory).trim(), colour: String(p.colour).trim(), price_pkr: Math.round(Number(p.price_pkr)), sale_pkr: p.sale_pkr === "" || p.sale_pkr == null ? null : Math.round(Number(p.sale_pkr)), image: String(p.image).trim(), tag: String(p.tag || "").trim(), sizes: p.sizes, active: p.active !== false, ...(p.stock == null ? {} : { stock: Math.max(0, Math.round(Number(p.stock))) }), updated_at: new Date().toISOString() }) });
      await audit(user.id, "product_saved", { product_id: p.id }); return json(200, { product: saved[0] });
    }

    if (input.action === "adjust_stock") {
      if (!(admin || warehouse)) return json(403, { error: "Your role cannot adjust inventory." });
      const product = await db("rpc/staff_adjust_stock", { method: "POST", body: JSON.stringify({ p_product_id: input.productId, p_delta: Number(input.delta), p_reason: input.reason, p_note: String(input.note || "").slice(0, 500), p_staff_user_id: user.id }) });
      return json(200, { product });
    }

    if (input.action === "contact") {
      if (!(admin || orderHandler)) return json(403, { error: "Your role cannot record customer contact." });
      const row = await db("order_contact_log", { method: "POST", body: JSON.stringify({ order_id: input.orderId, method: String(input.method || "Phone"), note: String(input.note || "").slice(0, 1000), outcome: String(input.outcome || "Contact attempted"), staff_user_id: user.id }) });
      await audit(user.id, "customer_contact_recorded", { order_id: input.orderId, outcome: input.outcome }); return json(200, { contact: row[0] });
    }

    if (input.action === "save_settings") {
      if (!admin) return json(403, { error: "Only an administrator can change store settings." });
      const allowedKeys = ["tax_rates", "exchange_rate"];
      for (const key of allowedKeys) if (input.settings?.[key] !== undefined) await db("store_settings?on_conflict=setting_key", { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ setting_key: key, setting_value: input.settings[key], updated_by: user.id, updated_at: new Date().toISOString() }) });
      await audit(user.id, "store_settings_saved", {}); return json(200, { ok: true });
    }

    if (input.action === "save_promotion") {
      if (!admin) return json(403, { error: "Only an administrator can manage promotion codes." });
      const p = input.promotion ?? {}, code = String(p.code || "").trim().toUpperCase();
      if (!/^[A-Z0-9_-]{3,30}$/.test(code) || !["percent", "fixed"].includes(p.discount_type) || Number(p.amount) <= 0) return json(400, { error: "Enter a valid code, discount type and amount." });
      const saved = await db("promotion_codes?on_conflict=code", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=representation" }, body: JSON.stringify({ code, discount_type: p.discount_type, amount: Number(p.amount), minimum_spend: Number(p.minimum_spend || 0), use_limit: Number(p.use_limit || 0), per_customer_limit: Number(p.per_customer_limit || 0), starts_at: p.starts_at || null, ends_at: p.ends_at || null, active: p.active !== false, updated_by: user.id, updated_at: new Date().toISOString() }) });
      await audit(user.id, "promotion_saved", { code }); return json(200, { promotion: saved[0] });
    }

    return json(400, { error: "Unknown staff action." });
  } catch (error) {
    console.error("staff-orders failed", error);
    return json(500, { error: "The staff request could not be completed. Check the staff console migration is installed." });
  }
});
