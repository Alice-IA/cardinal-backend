import { Router } from 'express';
import {
  betaApplyRateLimit,
  betaRegisterRateLimit,
  resendVerificationRateLimit,
} from '../../middlewares/beta-rate-limit.middleware';
import { asyncHandler } from '../../utils/async-handler';
import {
  betaApplyController,
  betaRegisterController,
  resendVerificationController,
  verifyEmailController,
} from './beta.controller';

export const betaRouter = Router();

betaRouter.post('/apply', betaApplyRateLimit, asyncHandler(betaApplyController));
betaRouter.post('/register', betaRegisterRateLimit, asyncHandler(betaRegisterController));
betaRouter.post('/verify-email', asyncHandler(verifyEmailController));
betaRouter.post(
  '/verify-email/resend',
  resendVerificationRateLimit,
  asyncHandler(resendVerificationController),
);
