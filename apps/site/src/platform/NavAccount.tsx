/**
 * Account entry in the site nav (flag-on builds only). Uses the nav's existing
 * link classes so it needs no extra CSS in the main bundle.
 */
import { NavLink } from "react-router-dom";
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
