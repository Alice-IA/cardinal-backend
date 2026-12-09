import type { Request, Response } from 'express';
import { redeemPromoCodeSchema } from './billing.schema';
import { redeemPromoCode } from './billing.service';
import { handleStripeWebhook } from './stripe.service';

export async function redeemPromoCodeController(req: Request, res: Response): Promise<void> {
  const input = redeemPromoCodeSchema.parse(req.body);
  // `authenticate` garantiza req.user antes de llegar aquí.
  const result = await redeemPromoCode(req.user!.id, input);
  res.status(200).json(result);
}

export async function stripeWebhookController(req: Request, res: Response): Promise<void> {
  const signature = req.headers['stripe-signature'];
  const result = await handleStripeWebhook(req.body, signature);
  res.status(200).json(result);
}
