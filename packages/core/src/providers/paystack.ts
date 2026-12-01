import { signedProvider } from './provider.js';

export const paystack = signedProvider('paystack', 'x-paystack-signature', 'event');
