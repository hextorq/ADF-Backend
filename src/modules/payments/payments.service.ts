import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { env } from "../../env.js";
import { pool } from "../../db/pool.js";
import { sendNotificationEmail } from "../../lib/notifications.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ORDERS_BACKUP_FILE = path.resolve(__dirname, "../../../uploads/bookstore_orders.json");

export interface CreateOrderInput {
  amountInInr: number;
  purpose: string;
  receipt?: string;
  notes?: Record<string, string>;
}

export interface VerifyPaymentInput {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

export interface BookstoreOrderItemInput {
  id: string | number;
  title: string;
  quantity: number;
  price: number;
}

export interface BookstoreCheckoutInput extends VerifyPaymentInput {
  customerName: string;
  customerEmail: string;
  customerPhone?: string;
  shippingAddress: string;
  totalAmount: number;
  items: BookstoreOrderItemInput[];
}

function getRazorpayAuthHeader(): string {
  const token = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString("base64");
  return `Basic ${token}`;
}

export async function createRazorpayOrder(input: CreateOrderInput) {
  const amountPaise = Math.round(input.amountInInr * 100);
  if (!Number.isFinite(amountPaise) || amountPaise < 100) {
    throw new Error("Invalid payment amount. Minimum is ₹1.");
  }

  const receipt = (input.receipt || `adf_${Date.now()}`).slice(0, 40);

  const response = await fetch("https://api.razorpay.com/v1/orders", {
    method: "POST",
    headers: {
      Authorization: getRazorpayAuthHeader(),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      amount: amountPaise,
      currency: "INR",
      receipt,
      notes: {
        purpose: input.purpose,
        ...(input.notes || {}),
      },
    }),
  });

  const data = (await response.json()) as any;
  if (!response.ok) {
    const message = data?.error?.description || data?.error?.reason || "Failed to create Razorpay order";
    throw new Error(message);
  }

  return {
    orderId: data.id as string,
    amount: data.amount as number,
    currency: (data.currency as string) || "INR",
    receipt: data.receipt as string,
    keyId: env.RAZORPAY_KEY_ID,
  };
}

export function verifyRazorpaySignature(input: VerifyPaymentInput): boolean {
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = input;
  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    return false;
  }

  const expected = crypto
    .createHmac("sha256", env.RAZORPAY_KEY_SECRET)
    .update(`${razorpay_order_id}|${razorpay_payment_id}`)
    .digest("hex");

  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(razorpay_signature, "utf8");
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

function saveOrderFallback(record: any) {
  try {
    const dir = path.dirname(ORDERS_BACKUP_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    let list: any[] = [];
    if (fs.existsSync(ORDERS_BACKUP_FILE)) {
      const raw = fs.readFileSync(ORDERS_BACKUP_FILE, "utf8");
      list = raw.trim() ? JSON.parse(raw) : [];
    }
    list.unshift(record);
    fs.writeFileSync(ORDERS_BACKUP_FILE, JSON.stringify(list, null, 2), "utf8");
  } catch (err) {
    console.warn("[PaymentsService] Failed to write fallback order:", (err as Error).message);
  }
}

export async function recordBookstoreOrder(input: BookstoreCheckoutInput) {
  const isValid = verifyRazorpaySignature(input);
  if (!isValid) {
    throw new Error("Invalid Razorpay payment signature. Verification failed.");
  }

  const shippingSummary = [
    input.customerName,
    input.customerPhone ? `Phone: ${input.customerPhone}` : "",
    input.shippingAddress,
  ]
    .filter(Boolean)
    .join(" | ");

  let orderId: string | number = `ORD-${Date.now().toString().slice(-6)}`;

  try {
    await pool.query("BEGIN");
    const orderRes = await pool.query(
      `INSERT INTO orders (user_email, total_amount, status, payment_intent_id, shipping_address)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [input.customerEmail, input.totalAmount, "paid", input.razorpay_payment_id, shippingSummary]
    );
    orderId = orderRes.rows[0].id;

    for (const item of input.items) {
      const numericBookId = Number(item.id);
      await pool.query(
        `INSERT INTO order_items (order_id, book_id, quantity, price_at_purchase)
         VALUES ($1, $2, $3, $4)`,
        [orderId, Number.isInteger(numericBookId) && numericBookId > 0 ? numericBookId : null, item.quantity, item.price]
      );
    }

    await pool.query("COMMIT");
  } catch (err) {
    await pool.query("ROLLBACK").catch(() => undefined);
    console.warn("[PaymentsService] DB order insert failed, using disk fallback:", (err as Error).message);
    saveOrderFallback({
      id: orderId,
      user_email: input.customerEmail,
      customer_name: input.customerName,
      customer_phone: input.customerPhone || "",
      total_amount: input.totalAmount,
      status: "paid",
      payment_intent_id: input.razorpay_payment_id,
      razorpay_order_id: input.razorpay_order_id,
      shipping_address: shippingSummary,
      items: input.items,
      created_at: new Date().toISOString(),
    });
  }

  if (input.customerEmail) {
    const itemsSummary = input.items
      .map((i) => `- ${i.title} x${i.quantity} (₹${(i.price * i.quantity).toFixed(2)})`)
      .join("\n");
    const hasEbook = input.items.some((i) => /e-?book/i.test(i.title));

    sendNotificationEmail({
      to: input.customerEmail,
      subject: `Order Confirmed (#${orderId}) - Academic Development Forum Bookstore`,
      message: `Dear ${input.customerName},\n\nThank you for your order with Academic Development Forum (ADF)!\n\nOrder ID: #${orderId}\nPayment ID: ${input.razorpay_payment_id}\nAmount Paid: ₹${input.totalAmount.toFixed(2)}\n\nItems:\n${itemsSummary}${hasEbook ? "\n\nNote: Your E-Book copy will be sent directly to this email address." : ""}\n\nShipping To:\n${input.shippingAddress}\n\nWarm regards,\nAcademic Development Forum (ADF)`,
    }).catch((e) => console.warn("[PaymentsService] Order email error:", (e as Error).message));
  }

  return {
    orderId,
    paymentId: input.razorpay_payment_id,
    status: "paid",
  };
}
