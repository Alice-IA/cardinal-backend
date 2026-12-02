import type { Request, Response } from 'express';
import {
  betaApplySchema,
  betaRegisterSchema,
  resendVerificationSchema,
  verifyEmailSchema,
} from './beta.schema';
import {
  applyToBeta,
  registerWithInvitation,
  resendVerificationEmail,
  verifyEmail,
} from './beta.service';

export async function betaApplyController(req: Request, res: Response): Promise<void> {
  const input = betaApplySchema.parse(req.body);
  const result = await applyToBeta(input);
  res.status(202).json(result);
}

export async function betaRegisterController(req: Request, res: Response): Promise<void> {
  const input = betaRegisterSchema.parse(req.body);
  const result = await registerWithInvitation(input);
  res.status(201).json(result);
}

export async function verifyEmailController(req: Request, res: Response): Promise<void> {
  const input = verifyEmailSchema.parse(req.body);
  const result = await verifyEmail(input);
  res.status(200).json(result);
}

export async function resendVerificationController(req: Request, res: Response): Promise<void> {
  const input = resendVerificationSchema.parse(req.body);
  const result = await resendVerificationEmail(input);
  res.status(200).json(result);
}
