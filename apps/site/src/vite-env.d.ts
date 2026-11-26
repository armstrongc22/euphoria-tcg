/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" enables the manga subscription platform routes (see src/platform/flags.ts). */
  readonly VITE_MANGA_PLATFORM?: string;
  /** Public support/contact address shown on account and legal pages. */
  readonly VITE_SUPPORT_EMAIL?: string;
}
