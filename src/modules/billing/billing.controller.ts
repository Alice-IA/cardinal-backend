import type { Request, Response } from 'express';
import { redeemPromoCodeSchema } from './billing.schema';
import { redeemPromoCode } from './billing.service';

export async function redeemPromoCodeController(req: Request, res: Response): Promise<void> {
  const input = redeemPromoCodeSchema.parse(req.body);
  // `authenticate` garantiza req.user antes de llegar aquí.
  const result = await redeemPromoCode(req.user!.id, input);
  res.status(200).json(result);
}
