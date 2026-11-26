/**
 * Public, admin-editable site settings (site_settings where is_public).
 * Read through RLS with the anon key; cached for the page session.
 */
import { useEffect, useState } from "react";
import { getSupabaseClient } from "@euphoria/core/supabase-client";
import { configuredSupportEmail } from "./flags";
import type { PublicSettings } from "./types";

let cache: Promise<PublicSettings> | null = null;

export function loadPublicSettings(force = false): Promise<PublicSettings> {
  if (cache && !force) return cache;
  const client = getSupabaseClient();
  if (!client) return Promise.resolve({});
  cache = (async () => {
    const { data, error } = await client.from("site_settings").select("key,value").eq("is_public", true);
    if (error || !data) return {};
    const out: Record<string, unknown> = {};
    for (const row of data as Array<{ key: string; value: unknown }>) out[row.key] = row.value;
    return out as PublicSettings;
  })();
  cache.catch(() => {
    cache = null;
  });
  return cache;
}

export function usePublicSettings(): { settings: PublicSettings; loaded: boolean } {
  const [settings, setSettings] = useState<PublicSettings>({});
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let alive = true;
    void loadPublicSettings().then((s) => {
      if (!alive) return;
      setSettings(s);
      setLoaded(true);
    });
    return () => {
      alive = false;
    };
  }, []);
  return { settings, loaded };
}

/** Admin-set support address, else the build-configured one, else null. */
export function useSupportEmail(): string | null {
  const { settings } = usePublicSettings();
  const fromSettings = typeof settings.support_email === "string" ? settings.support_email.trim() : "";
  return fromSettings !== "" ? fromSettings : configuredSupportEmail();
}

/** Default mission copy if the admin has not changed it (matches the migration seed). */
export const DEFAULT_MISSION =
  "AI is helping us get EUPHORIA off the ground. Your support will help us build the team that takes it to the next level.";
