import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(16),
  JWT_EXPIRES_IN: z.string().default("7d"),
  PORT: z.coerce.number().default(3001),
  ADMIN_EMAIL: z.string().email(),
  ADMIN_PASSWORD: z.string().min(1),
  COOKIE_NAME: z.string().default("adf_session"),
  FRONTEND_ORIGIN: z.string().min(1),
  NODE_ENV: z.string().default("development"),
  // Optional override. Defaults to <backend>/uploads.
  UPLOADS_DIR: z.string().optional(),
  RAZORPAY_KEY_ID: z.string().default("rzp_live_U7A7l4OdkuU9Bv"),
  RAZORPAY_KEY_SECRET: z.string().default("Sy54LL043UJ2DRBcM3j5yLrl"),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment configuration:", parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
