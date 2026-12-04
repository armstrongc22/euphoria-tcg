/**
 * Account entries in the site nav (flag-on builds only). Uses the nav's existing
 * link classes so it needs no extra CSS in the main bundle.
 *
 * NavAccount: Sign in / Account. NavEditor: "Editor", to the publishing
 * dashboard (/admin: chapters, manga pages and the blog), shown only to an
 * admin account. An admin whose session isn't unlocked yet lands on the
 * dashboard's PIN and emailed-code steps first; Postgres and the Worker
 * enforce access either way, this only decides what the nav shows.
 */
import { useEffect, useState } from "react";
import { NavLink } from "react-router-dom";
import { loadIsAdminAccount } from "./account/accountDb";
import { useAuthOptional } from "./auth";

export function NavAccount({ className }: { className: string }) {
  const auth = useAuthOptional();
  if (!auth || !auth.configured) return null;
  const signedIn = auth.user !== null;
  return (
    <NavLink
      to={signedIn ? "/account" : "/account/login"}
      className={({ isActive }) => className + (isActive ? " eu-nav__link--active" : "")}
    >
      {signedIn ? "Account" : "Sign in"}
    </NavLink>
  );
}

/** my_admin_status() per signed-in user, asked once per page load. */
const adminAccountChecks = new Map<string, Promise<boolean>>();

/**
 * Whether the signed-in account is an admin account (an app_admins row),
 * before or after its PIN and emailed-code steps. False while unknown and when signed out.
 */
export function useIsAdminAccount(): boolean {
  const auth = useAuthOptional();
  const userId = auth?.user?.id ?? null;
  const verifiedAdmin = auth?.me?.admin.isAdmin === true;
  const [checked, setChecked] = useState<{ userId: string; isAdmin: boolean } | null>(null);

  useEffect(() => {
    if (userId === null || verifiedAdmin) return;
    let alive = true;
    let check = adminAccountChecks.get(userId);
    if (check === undefined) {
      check = loadIsAdminAccount().catch(() => false);
      adminAccountChecks.set(userId, check);
    }
    void check.then((isAdmin) => {
      if (alive) setChecked({ userId, isAdmin });
    });
    return () => {
      alive = false;
    };
  }, [userId, verifiedAdmin]);

  if (userId === null) return false;
  return verifiedAdmin || (checked?.userId === userId && checked.isAdmin);
}

/** "Editor": the publishing dashboard, for admin accounts only. `item` wraps it in an <li>. */
export function NavEditor({ className, item = false }: { className: string; item?: boolean }) {
  const auth = useAuthOptional();
  const isAdmin = useIsAdminAccount();
  if (!auth || !auth.configured || auth.user === null || !isAdmin) return null;
  const link = (
    <NavLink to="/admin" className={({ isActive }) => className + (isActive ? " eu-nav__link--active" : "")}>
      Editor
    </NavLink>
  );
  return item ? <li>{link}</li> : link;
}
