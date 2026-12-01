import { signal } from '@preact/signals';

/**
 * When the app last came to the front (server-free: this device's clock), set by main.tsx's
 * onFront. The status line waits a moment for a connection to come back only just after it, where
 * the phone's app always finds its socket dead; a connection lost while in use is said at once.
 */
export const cameToFront = signal(0);
