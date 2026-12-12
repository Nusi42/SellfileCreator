/**
 * version.ts
 *
 * Single source of truth for the app Version string used in SFC exports, and for the
 * version/author text the app shows people (footer, help, note header, watermarks).
 */
// Centralized app version, injected from package.json by Vite define
// During build, __APP_VERSION__ is replaced with the package.json version.
declare const __APP_VERSION__: string;

// The host application's version, injected from SFC_HOST_VERSION by Vite define ('' when unset).
declare const __HOST_VERSION__: string;

export const APP_VERSION: string = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0-dev';

// The host application's version, when one built this creator to embed it (SFC_HOST_VERSION).
const HOST_VERSION: string = typeof __HOST_VERSION__ !== 'undefined' ? __HOST_VERSION__ : '';

/** The version as people read it (footer, help, watermarks), without the leading "v".
 *  An embedded build reads `1.0.50/v0.4.1`: the host's release pins this creator's commit,
 *  so our own `-dev` adds nothing, and a host dev build keeps its own `-dev`.
 *  Files and the update check use APP_VERSION. */
export const APP_VERSION_LABEL: string = HOST_VERSION
  ? `${APP_VERSION.replace(/-dev$/, '')}/v${HOST_VERSION}`
  : APP_VERSION;

/** The displayed version with its "v" prefix, e.g. `v1.0.50` — every place that shows it. */
export const APP_VERSION_TEXT: string = `v${APP_VERSION_LABEL}`;

/** The author's public name as the app shows it. */
export const APP_AUTHOR = 'Nusi㊷';

/** The copyright line shown beside the version (footer, help). */
export const APP_COPYRIGHT = `© ${APP_AUTHOR} - 2026`;
