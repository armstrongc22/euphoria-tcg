/** Small HTTP helpers shared by every route. */

const API_HEADERS: Record<string, string> = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

export function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...API_HEADERS, ...extra } });
}

/** A typed failure that routes throw and the app turns into a JSON response. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message ?? code);
  }
}

export const badRequest = (code = "bad_request", message?: string) => new HttpError(400, code, message);
export const unauthorized = () => new HttpError(401, "unauthorized", "Sign in required.");
export const forbidden = (code = "forbidden", message?: string) => new HttpError(403, code, message);
export const notFound = () => new HttpError(404, "not_found");
export const notConfigured = (what: string) =>
  new HttpError(503, "not_configured", `${what} is not configured in this environment.`);

export function errorResponse(err: unknown): Response {
  if (err instanceof HttpError) {
    return json(
      { error: err.code, message: err.message, ...(err.details ?? {}) },
      err.status,
      err.status === 429 ? { "Retry-After": "60" } : {},
    );
  }
  console.error("Unhandled error", err);
  return json({ error: "internal_error", message: "Something went wrong." }, 500);
}

/** Parses a JSON body with a size cap; throws 400 on anything malformed. */
export async function readJson<T>(request: Request, maxBytes = 16_384): Promise<T> {
  const len = Number(request.headers.get("content-length") ?? "0");
  if (len > maxBytes) throw new HttpError(413, "payload_too_large");
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, "payload_too_large");
  if (text.trim() === "") return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw badRequest("invalid_json");
  }
}

export function bearerToken(request: Request): string | null {
  const h = request.headers.get("authorization") ?? "";
  const m = /^Bearer\s+([A-Za-z0-9._~+/=-]+)$/.exec(h.trim());
  return m?.[1] ?? null;
}

export function isUuid(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}
