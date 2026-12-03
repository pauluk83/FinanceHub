/** True only for the static site build served at the domain root. */
export const HOSTED_WEB = import.meta.env.VITE_HOSTED_WEB === '1';

/**
 * True when the page was loaded by the iPhone app's own loopback server rather
 * than from the hosted site. Passkey and social sign-in are bound to the hosted
 * domain, so this switches the login screen to the email and password path, and
 * it turns off the service worker, which must never serve an older bundled build.
 */
export const BUNDLED_APP = (typeof window !== 'undefined' ? window.location?.hostname : undefined) === '127.0.0.1';

/** True only for the Microsoft Store (AppX) renderer build. */
export const STORE_BUILD = import.meta.env.VITE_STORE_BUILD === '1';
