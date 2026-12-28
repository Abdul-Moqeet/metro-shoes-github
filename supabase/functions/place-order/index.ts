const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

function escapeEmailHtml(value: unknown): string {
  const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return String(value ?? "").replace(/[&<>"']/g, (character) => entities[character]);
}

async function sendOrderEmail(order: {
  orderId: string; customerName: string; customerEmail: string; customerMobile: string;
  addressLine1: string; addressLine2: string | null; city: string; postalCode: string;
  region: string; paymentMethod: string; paymentStatus: string; totalMinor: number;
  currency: string; items: Array<{ name: string; size: string; qty: number }>;
}, audience: "customer" | "staff"): Promise<void> {
  const apiKey = Deno.env.get("resend_API") ?? Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("ORDER_EMAIL_FROM");
  const to = audience === "customer" ? order.customerEmail : Deno.env.get("STAFF_ORDER_EMAIL");
  if (!apiKey || !from || !to) {
    console.warn(`Order ${order.orderId}: ${audience} email skipped; configure RESEND_API_KEY, ORDER_EMAIL_FROM, and STAFF_ORDER_EMAIL for staff notices.`);
    return;
  }
  const isStaff = audience === "staff";
  const amount = Number(order.totalMinor) / 100;
  const total = order.currency.toLowerCase() === "pkr"
    ? `Rs ${amount.toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : `£${amount.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const address = [order.addressLine1, order.addressLine2, order.city, order.postalCode, order.region === "PK" ? "Pakistan" : "United Kingdom"].filter(Boolean).join(", ");
  const itemsText = order.items.map((item) => `${item.name} (${item.size}) × ${item.qty}`).join("\n");
  const itemRows = order.items.map((item) => `<li>${escapeEmailHtml(item.name)} (${escapeEmailHtml(item.size)}) × ${Number(item.qty)}</li>`).join("");
  const subject = isStaff ? `New Metro Shoes order ${order.orderId}` : `We received your Metro Shoes order ${order.orderId}`;
  const text = isStaff
    ? `A new Metro Shoes order needs customer confirmation.\nOrder: ${order.orderId}\nCustomer: ${order.customerName}\nEmail: ${order.customerEmail}\nMobile: ${order.customerMobile}\nDelivery: ${address}\nPayment: ${order.paymentMethod} (${order.paymentStatus})\nTotal: ${total}\nItems:\n${itemsText}`
    : `Hi ${order.customerName},\n\nWe have received your order and it is awaiting confirmation. Our team will contact you before processing.\n\nOrder: ${order.orderId}\nPayment: ${order.paymentMethod} (${order.paymentStatus})\nTotal: ${total}\nDelivery address: ${address}\nItems:\n${itemsText}\n\nThank you,\nMetro Shoes`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:#272522"><h1 style="color:#604775">${isStaff ? "New order received" : "Thanks for your order"}</h1><p>${isStaff ? "A new Metro Shoes order needs customer confirmation." : `Hi ${escapeEmailHtml(order.customerName)}, we have received your order. It is awaiting confirmation. Our team will contact you before processing.`}</p><p><strong>Order:</strong> ${escapeEmailHtml(order.orderId)}<br><strong>Payment:</strong> ${escapeEmailHtml(order.paymentMethod)} (${escapeEmailHtml(order.paymentStatus)})<br><strong>Total:</strong> ${escapeEmailHtml(total)}<br><strong>Delivery:</strong> ${escapeEmailHtml(address)}</p>${isStaff ? `<p><strong>Customer:</strong> ${escapeEmailHtml(order.customerName)}<br><strong>Email:</strong> ${escapeEmailHtml(order.customerEmail)}<br><strong>Mobile:</strong> ${escapeEmailHtml(order.customerMobile)}</p>` : ""}<h2>Items</h2><ul>${itemRows}</ul><p>Metro Shoes</p></div>`;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": `${order.orderId}:${audience}:received` },
      body: JSON.stringify({ from, to, subject, html, text }),
    });
    if (!response.ok) console.error(`Order ${order.orderId}: ${audience} email failed`, await response.text());
  } catch (error) {
    console.error(`Order ${order.orderId}: ${audience} email request failed`, error);
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json(405, { error: "POST required" });

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" };

  try {
    const userToken = req.headers.get("authorization") ?? "";
    let user: { id?: string; email?: string } | null = null;
    if (userToken) {
      const identity = await fetch(`${supabaseUrl}/auth/v1/user`, {
        headers: { apikey: Deno.env.get("SUPABASE_ANON_KEY")!, Authorization: userToken },
      });
      if (identity.ok) user = await identity.json();
    }
    const input = await req.json();
    const customer = input.customer ?? {};
    const region = input.region === "UK" ? "UK" : input.region === "PK" ? "PK" : null;
    const method = input.paymentMethod === "cod" ? "cod" : input.paymentMethod === "stripe" ? "stripe" : null;
    const lines = input.items;
    const name = String(customer.name ?? "").trim().slice(0, 100);
    const email = String(customer.email ?? "").trim().toLowerCase().slice(0, 180);
    const mobile = String(customer.mobile ?? "").trim().slice(0, 30);
    const addressLine1 = String(customer.addressLine1 ?? "").trim().slice(0, 180);
    const addressLine2 = String(customer.addressLine2 ?? "").trim().slice(0, 120);
    const city = String(customer.city ?? "").trim().slice(0, 100);
    const postalCode = String(customer.postalCode ?? "").trim().slice(0, 20);
    if (!region || !method || !name || !/^\S+@\S+\.\S+$/.test(email) || addressLine1.length < 4 || !city || !/^[A-Za-z0-9][A-Za-z0-9 -]{1,18}[A-Za-z0-9]$/i.test(postalCode) || !Array.isArray(lines) || lines.length < 1 || lines.length > 20) {
      return json(400, { error: "Check the delivery details and bag." });
    }
    if (user?.email && String(user.email).toLowerCase() !== email) return json(403, { error: "Use the email address on your Metro Shoes account." });
    if (method === "cod" && region !== "PK") return json(400, { error: "Cash on delivery is available in Pakistan only." });
    if (region === "PK" && !/^\+923\d{9}$/.test(mobile)) return json(400, { error: "Enter a valid Pakistan mobile number." });
    if (region === "UK" && !/^\+447\d{9}$/.test(mobile)) return json(400, { error: "Enter a valid UK mobile number." });

    const cleanLines = lines.map((line: Record<string, unknown>) => ({
      id: String(line.id ?? ""), size: String(line.size ?? "").slice(0, 30), qty: Number(line.qty),
    }));
    if (cleanLines.some((line) => !line.id || !line.size || !Number.isInteger(line.qty) || line.qty < 1 || line.qty > 5)) {
      return json(400, { error: "One or more bag items are invalid." });
    }
    const ids = [...new Set(cleanLines.map((line) => line.id))];
    const productResp = await fetch(`${supabaseUrl}/rest/v1/products?select=id,name,category,price_pkr,sale_pkr,stock,sizes,active&id=in.(${ids.join(",")})`, { headers });
    if (!productResp.ok) throw new Error("Could not load the current catalogue.");
    const dbProducts = await productResp.json();
    const byId = new Map(dbProducts.map((product: Record<string, unknown>) => [product.id, product]));
    for (const line of cleanLines) {
      const product = byId.get(line.id) as Record<string, unknown> | undefined;
      if (!product || product.active !== true || Number(product.stock) < line.qty || !(product.sizes as string[]).includes(line.size)) {
        return json(409, { error: "A bag item is no longer available. Refresh the collection and try again." });
      }
    }

    const rate = 375;
    const toMoney = (pkr: number) => region === "PK" ? pkr : Math.round((pkr / rate * 1.02) * 100) / 100;
    const priced = cleanLines.map((line) => {
      const p = byId.get(line.id) as Record<string, unknown>;
      const regular = toMoney(Number(p.price_pkr));
      const sale = p.sale_pkr === null ? null : toMoney(Number(p.sale_pkr));
      const unit = sale ?? regular;
      return { id: line.id, name: String(p.name), category: String(p.category), size: line.size, qty: line.qty, unit, regular, sale, subtotal: unit * line.qty };
    });
    const regularLines = priced.filter((line) => line.sale === null);
    const fullTotal = regularLines.reduce((sum, line) => sum + line.subtotal, 0);
    let bundle = 0;
    if (regularLines.some((line) => line.category === "Shoes") && regularLines.some((line) => line.category === "Handbags")) {
      bundle = Math.round(Math.min(...regularLines.filter((line) => line.category === "Handbags").map((line) => line.unit)) * 10) / 100;
    }
    const spentResp = await fetch(`${supabaseUrl}/rest/v1/orders?select=total_minor&customer_email=eq.${encodeURIComponent(email)}&status=eq.Delivered&region=eq.PK&limit=1000`, { headers });
    const previous = spentResp.ok ? await spentResp.json() : [];
    const spentPkr = previous.reduce((sum: number, row: Record<string, unknown>) => sum + Number(row.total_minor) / 100, 0);
    const loyaltyRate = region === "PK" ? (spentPkr >= 150000 ? 0.1 : spentPkr >= 50000 ? 0.05 : 0) : 0;
    const loyalty = Math.round(Math.max(0, fullTotal - bundle) * loyaltyRate * 100) / 100;
    const promoCode = String(input.promoCode ?? "").trim().toUpperCase();
    const promoBase = Math.max(0, fullTotal - bundle - loyalty);
    const promo = promoCode === "METRO10" ? Math.round(promoBase * 10) / 100 : 0;
    const discount = Math.min(bundle + loyalty + promo, Math.round(fullTotal * 30) / 100);
    const goods = priced.reduce((sum, line) => sum + line.subtotal, 0) - discount;
    const delivery = region === "PK" ? (goods >= 10000 ? 0 : goods >= 5000 ? 150 : 250) : (goods >= 100 ? 0 : goods >= 50 ? 2.99 : 4.99);
    const codFee = method === "cod" ? 100 : 0;
    const total = Math.round((goods + delivery + codFee) * 100) / 100;
    if (method === "cod" && total > 50000) return json(400, { error: "Cash on delivery is available up to Rs 50,000." });
    const stripeKey = method === "stripe" ? (Deno.env.get("stripe_key") ?? Deno.env.get("STRIPE_SECRET_KEY")) : null;
    if (method === "stripe" && !stripeKey) return json(503, { error: "Stripe test mode is not configured in Supabase yet." });

    const reserved = await fetch(`${supabaseUrl}/rest/v1/rpc/reserve_stock`, {
      method: "POST", headers, body: JSON.stringify({ p_items: cleanLines }),
    });
    if (!reserved.ok) return json(409, { error: "A bag item just sold out. Refresh the collection and try again." });

    const id = `MS-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    let checkoutUrl: string | null = null;
    let sessionId: string | null = null;
    if (method === "stripe") {
      const origin = new URL(req.headers.get("origin") ?? "http://localhost").origin;
      const form = new URLSearchParams();
      form.set("mode", "payment");
      form.set("client_reference_id", id);
      form.set("metadata[order_id]", id);
      if (user?.id) form.set("metadata[user_id]", user.id);
      form.set("line_items[0][price_data][currency]", region === "PK" ? "pkr" : "gbp");
      form.set("line_items[0][price_data][product_data][name]", `Metro Shoes order ${id}`);
      form.set("line_items[0][price_data][unit_amount]", String(Math.round(total * 100)));
      form.set("line_items[0][quantity]", "1");
      form.set("success_url", `${origin}/?payment=success&session_id={CHECKOUT_SESSION_ID}`);
      form.set("cancel_url", `${origin}/?payment=cancelled&session_id={CHECKOUT_SESSION_ID}`);
      const stripeResp = await fetch("https://api.stripe.com/v1/checkout/sessions", {
        method: "POST", headers: { Authorization: `Bearer ${stripeKey}`, "Content-Type": "application/x-www-form-urlencoded" }, body: form,
      });
      const session = await stripeResp.json();
      if (!stripeResp.ok) {
        await fetch(`${supabaseUrl}/rest/v1/rpc/release_stock`, { method: "POST", headers, body: JSON.stringify({ p_items: cleanLines }) });
        return json(502, { error: "Stripe could not start checkout. Check the Stripe test account and currency settings." });
      }
      checkoutUrl = session.url;
      sessionId = session.id;
    }

    const order = {
      id, user_id: user?.id ?? null, customer_name: name, customer_email: email, customer_mobile: mobile, address_line1: addressLine1, address_line2: addressLine2 || null, city, postal_code: postalCode.toUpperCase(), region,
      payment_method: method, payment_status: method === "cod" ? "cash_due" : "pending",
      status: "Awaiting confirmation", items: priced, total_minor: Math.round(total * 100),
      currency: region === "PK" ? "pkr" : "gbp", promo_code: promoCode || null, stripe_session_id: sessionId,
    };
    const saved = await fetch(`${supabaseUrl}/rest/v1/orders`, {
      method: "POST", headers: { ...headers, Prefer: "return=minimal" }, body: JSON.stringify(order),
    });
    if (!saved.ok) {
      await fetch(`${supabaseUrl}/rest/v1/rpc/release_stock`, { method: "POST", headers, body: JSON.stringify({ p_items: cleanLines }) });
      throw new Error("The order could not be saved. Please try again.");
    }
    const initialHistory = await fetch(`${supabaseUrl}/rest/v1/order_status_history`, {
      method: "POST", headers: { ...headers, Prefer: "return=minimal" },
      body: JSON.stringify({ order_id: id, old_status: null, new_status: order.status, changed_by: user?.id ?? null }),
    });
    if (!initialHistory.ok) console.error(`Order ${id}: initial status history could not be recorded.`, await initialHistory.text());
    const emailInfo = {
      orderId: id, customerName: name, customerEmail: email, customerMobile: mobile,
      addressLine1, addressLine2: addressLine2 || null, city, postalCode: postalCode.toUpperCase(), region,
      paymentMethod: method === "cod" ? "Cash on delivery" : "Card (Stripe)",
      paymentStatus: method === "cod" ? "cash due at delivery" : "awaiting payment",
      totalMinor: order.total_minor, currency: order.currency, items: priced,
    };
    await Promise.all([sendOrderEmail(emailInfo, "customer"), sendOrderEmail(emailInfo, "staff")]);
    return json(200, { orderId: id, checkoutUrl, total, currency: order.currency, status: order.status });
  } catch (error) {
    console.error("place-order failed", error);
    return json(500, { error: "The order could not be completed. Please try again." });
  }
});
