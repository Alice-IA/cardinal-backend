import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware';
import { asyncHandler } from '../../utils/async-handler';
import { redeemPromoCodeController } from './billing.controller';

export const billingRouter = Router();

billingRouter.post('/redeem', authenticate, asyncHandler(redeemPromoCodeController));
