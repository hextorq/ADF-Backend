import { Router } from "express";
import { asyncHandler } from "../../middleware/asyncHandler.js";
import * as controller from "./payments.controller.js";

const router = Router();

router.get("/config", controller.getPublicConfig);
router.post("/create-order", asyncHandler(controller.createOrder));
router.post("/verify", controller.verifyPayment);
router.post("/bookstore/checkout", asyncHandler(controller.bookstoreCheckout));

export const paymentsRouter = router;
