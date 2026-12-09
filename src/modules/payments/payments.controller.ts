import { Request, Response } from "express";
import { z } from "zod";
import { env } from "../../env.js";
import * as paymentsService from "./payments.service.js";

const createOrderSchema = z.object({
  amount: z.coerce.number().positive(),
  purpose: z.string().min(1).max(120).default("ADF Payment"),
  receipt: z.string().max(40).optional(),
  notes: z.record(z.string()).optional(),
});

const verifySchema = z.object({
  razorpay_order_id: z.string().min(1),
  razorpay_payment_id: z.string().min(1),
  razorpay_signature: z.string().min(1),
});

const bookstoreCheckoutSchema = verifySchema.extend({
  customerName: z.string().min(1),
  customerEmail: z.string().email(),
  customerPhone: z.string().optional(),
  shippingAddress: z.string().min(3),
  totalAmount: z.coerce.number().positive(),
  items: z
    .array(
      z.object({
        id: z.union([z.string(), z.number()]),
        title: z.string(),
        quantity: z.coerce.number().int().positive(),
        price: z.coerce.number().nonnegative(),
      })
    )
    .min(1),
});

export function getPublicConfig(_req: Request, res: Response) {
  res.json({ keyId: env.RAZORPAY_KEY_ID });
}

export async function createOrder(req: Request, res: Response) {
  const parsed = createOrderSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid order parameters", details: parsed.error.flatten() });
  }

  try {
    const order = await paymentsService.createRazorpayOrder({
      amountInInr: parsed.data.amount,
      purpose: parsed.data.purpose,
      receipt: parsed.data.receipt,
      notes: parsed.data.notes,
    });
    res.json(order);
  } catch (err) {
    console.error("[PaymentsController] Create order error:", err);
    res.status(502).json({ error: (err as Error).message || "Failed to initialize Razorpay order" });
  }
}

export function verifyPayment(req: Request, res: Response) {
  const parsed = verifySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Missing Razorpay verification fields" });
  }

  const verified = paymentsService.verifyRazorpaySignature(parsed.data);
  if (!verified) {
    return res.status(400).json({ verified: false, error: "Payment signature verification failed" });
  }

  res.json({
    verified: true,
    orderId: parsed.data.razorpay_order_id,
    paymentId: parsed.data.razorpay_payment_id,
  });
}

export async function bookstoreCheckout(req: Request, res: Response) {
  const parsed = bookstoreCheckoutSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid checkout payload", details: parsed.error.flatten() });
  }

  try {
    const result = await paymentsService.recordBookstoreOrder(parsed.data);
    res.json({ success: true, ...result });
  } catch (err) {
    console.error("[PaymentsController] Bookstore checkout error:", err);
    res.status(400).json({ error: (err as Error).message || "Failed to complete bookstore checkout" });
  }
}
