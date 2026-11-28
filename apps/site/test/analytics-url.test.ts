import { describe, expect, it } from "vitest";
import { redactForAnalytics, redactedPath } from "../src/analyticsUrl";

describe("analytics URLs never carry one-time secrets", () => {
  it("replaces verification tokens, auth codes and a next= that carries them; drops the fragment", () => {
    const token = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-ab";
    expect(redactForAnalytics(`https://x.test/account/verify?token=${token}`)).toBe(
      "https://x.test/account/verify?token=redacted",
    );
    const login = `https://x.test/account/login?next=${encodeURIComponent(`/account/verify?token=${token}`)}`;
    expect(redactForAnalytics(login)).not.toContain(token);
    expect(redactForAnalytics("https://x.test/account/reset?code=abc#access_token=jwt&type=recovery")).toBe(
      "https://x.test/account/reset?code=redacted",
    );
    expect(redactedPath(`https://x.test/account/verify?token=${token}&utm_source=substack`)).toBe(
      "/account/verify?token=redacted&utm_source=substack",
    );
  });

  it("leaves ordinary pages and campaign tags alone", () => {
    expect(redactForAnalytics("https://x.test/manga/chapter/one?utm_source=webtoon")).toBe(
      "https://x.test/manga/chapter/one?utm_source=webtoon",
    );
    expect(redactedPath("not a url")).toBe("/");
  });
});
