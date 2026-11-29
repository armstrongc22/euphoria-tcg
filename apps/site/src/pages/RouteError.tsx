import { isRouteErrorResponse, Link, useRouteError } from "react-router-dom";

/**
 * Shown when a page can't load: most often its chunk, after a new release
 * replaced the files an open tab was built from. Reloading fetches the new
 * ones. Plain markup, no shared chrome: the Layout may be what failed.
 */
export function RouteError() {
  const error = useRouteError();
  const notFound = isRouteErrorResponse(error) && error.status === 404;
  return (
    <main className="eu-main" id="main">
      <div className="bw-notfound">
        <p className="bw-eyebrow">{notFound ? "Lost in the dark" : "Interrupted"}</p>
        <h1 className="bw-display">{notFound ? "This path leads nowhere." : "This page didn't load."}</h1>
        <p className="bw-lede">
          {notFound
            ? "The page you were looking for doesn't exist."
            : "The connection may have dropped, or the site was just updated. Reloading usually brings it back."}
        </p>
        <div className="bw-notfound__actions">
          {notFound ? null : (
            <button type="button" className="eu-btn" onClick={() => window.location.reload()}>
              Reload the page
            </button>
          )}
          <Link to="/" className={notFound ? "eu-btn" : "eu-btn eu-btn--ghost"}>
            Return to the fountain
          </Link>
        </div>
      </div>
    </main>
  );
}
