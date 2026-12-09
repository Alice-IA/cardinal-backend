import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { env } from './config/env';
import { errorMiddleware } from './middlewares/error.middleware';
import { authRouter } from './modules/auth/auth.routes';
import { betaRouter } from './modules/beta/beta.routes';
import { stripeWebhookController } from './modules/billing/billing.controller';
import { billingRouter } from './modules/billing/billing.routes';
import { asyncHandler } from './utils/async-handler';
import { httpLogger } from './utils/logger';

export const app = express();

app.disable('x-powered-by');

// Orígenes explícitos + credentials: la cookie de refresh viaja cross-origin.
app.use(
  cors({
    origin: env.CORS_ORIGINS,
    credentials: true,
  }),
);

app.use(helmet());

// El webhook de Stripe requiere el cuerpo crudo exacto para verificar su firma;
// debe montarse ANTES del parser JSON global.
app.post(
  '/billing/webhook',
  express.raw({ type: 'application/json', limit: '512kb' }),
  asyncHandler(stripeWebhookController),
);

app.use(express.json({ limit: '100kb' }));
app.use(httpLogger);

app.use('/auth', authRouter);
app.use('/beta', betaRouter);
app.use('/billing', billingRouter);

app.use(errorMiddleware);
