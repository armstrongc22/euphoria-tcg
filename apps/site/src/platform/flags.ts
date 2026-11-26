/**
 * Build-time switch for the manga subscription platform.
 *
 * OFF unless the build sets VITE_MANGA_PLATFORM=1. Production CI does not set
 * it, so a production build keeps today's exact routes, nav, footer and /manga
 * page. Flip it only at the approved January activation
 * (JANUARY_LAUNCH_CHECKLIST.md), together with the Worker deployment.
 */
export const MANGA_PLATFORM_ENABLED: boolean = import.meta.env.VITE_MANGA_PLATFORM === "1";

/**
 * Support/contact address from build configuration (VITE_SUPPORT_EMAIL). The
 * site_settings "support_email" value, when set by an admin, takes precedence
 * at runtime (see useSupportEmail). Never hardcode an address in components.
 */
export function configuredSupportEmail(): string | null {
  const v: unknown = import.meta.env.VITE_SUPPORT_EMAIL;
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}
