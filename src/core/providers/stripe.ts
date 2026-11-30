import { signedProvider } from './provider.js';

export const stripe = signedProvider('stripe', 'stripe-signature', 'type');
