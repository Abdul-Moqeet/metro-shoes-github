type OrderEmailInput = {
  orderId: string;
  customerName: string;
  customerEmail: string;
  customerMobile: string;
  addressLine1: string;
  addressLine2?: string | null;
  city: string;
  postalCode: string;
  region: string;
  paymentMethod: string;
  paymentStatus: string;
  totalMinor: number;
  currency: string;
  items: Array<{ name: string; size: string; qty: number; subtotal?: number }>;
};

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[character]!));
}

function formatAmount(minor: number, currency: string): string {
  const amount = Number(minor) / 100;
  return currency.toLowerCase() === "pkr"
    ? `Rs ${amount.toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : `£${amount.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export async function sendOrderEmail(input: OrderEmailInput, audience: "customer" | "staff"): Promise<void> {
  const apiKey = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("ORDER_EMAIL_FROM");
  const to = audience === "customer" ? input.customerEmail : Deno.env.get("STAFF_ORDER_EMAIL");
  if (!apiKey || !from || !to) {
    console.warn(`Order ${input.orderId}: ${audience} email skipped; configure RESEND_API_KEY, ORDER_EMAIL_FROM, and STAFF_ORDER_EMAIL for staff notices.`);
    return;
  }

  const isStaff = audience === "staff";
  const subject = isStaff ? `New Metro Shoes order ${input.orderId}` : `We received your Metro Shoes order ${input.orderId}`;
  const items = input.items.map((item) => `${item.name} (${item.size}) × ${item.qty}`).join("\n");
  const itemRows = input.items.map((item) => `<li>${escapeHtml(item.name)} (${escapeHtml(item.size)}) × ${Number(item.qty)}</li>`).join("");
  const address = [input.addressLine1, input.addressLine2, input.city, input.postalCode, input.region === "PK" ? "Pakistan" : "United Kingdom"]
    .filter(Boolean).join(", ");
  const detail = isStaff
    ? `Customer: ${input.customerName}\nEmail: ${input.customerEmail}\nMobile: ${input.customerMobile}\nDelivery: ${address}\nPayment: ${input.paymentMethod} (${input.paymentStatus})\nItems:\n${items}`
    : `Hi ${input.customerName},\n\nWe have received your order and it is awaiting confirmation. Our team will contact you before processing.\n\nOrder: ${input.orderId}\nPayment: ${input.paymentMethod} (${input.paymentStatus})\nTotal: ${formatAmount(input.totalMinor, input.currency)}\nDelivery address: ${address}\n\nItems:\n${items}\n\nThank you,\nMetro Shoes`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:#272522"><h1 style="color:#604775">${isStaff ? "New order received" : "Thanks for your order"}</h1><p>${isStaff ? "A new Metro Shoes order needs customer confirmation." : `Hi ${escapeHtml(input.customerName)}, we have received your order. It is awaiting confirmation. Our team will contact you before processing.`}</p><p><strong>Order:</strong> ${escapeHtml(input.orderId)}<br><strong>Payment:</strong> ${escapeHtml(input.paymentMethod)} (${escapeHtml(input.paymentStatus)})<br><strong>Total:</strong> ${escapeHtml(formatAmount(input.totalMinor, input.currency))}<br><strong>Delivery:</strong> ${escapeHtml(address)}</p>${isStaff ? `<p><strong>Customer:</strong> ${escapeHtml(input.customerName)}<br><strong>Email:</strong> ${escapeHtml(input.customerEmail)}<br><strong>Mobile:</strong> ${escapeHtml(input.customerMobile)}</p>` : ""}<h2>Items</h2><ul>${itemRows}</ul><p>Metro Shoes</p></div>`;

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": `${input.orderId}:${audience}:received` },
      body: JSON.stringify({ from, to, subject, html, text: detail }),
    });
    if (!response.ok) console.error(`Order ${input.orderId}: ${audience} email failed`, await response.text());
  } catch (error) {
    console.error(`Order ${input.orderId}: ${audience} email request failed`, error);
  }
}
