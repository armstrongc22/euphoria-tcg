/**
 * Publishing dashboard — pure helpers (no DOM, no network). The limits here
 * mirror the CHECK constraints in the manga platform migration and the
 * Worker's upload rules; these tests pin that mirror.
 */
import { describe, expect, it } from "vitest";
import {
  subscriptionEndNote,
  centsToDollarsInput,
  chapterState,
  chunk,
  detectSpread,
  effectiveImageType,
  emptyChapterForm,
  cleanCode,
  cleanPin,
  gateFromStatus,
  unlockErrorText,
  weakPin,
  grantActive,
  grantKindLabel,
  isHttpsUrl,
  isValidEmail,
  isValidSlug,
  isoToLocalInput,
  localInputToIso,
  metricEntries,
  metricNumber,
  moveItem,
  naturalCompare,
  naturalSortByName,
  normalizeChapterNumber,
  parseCsv,
  parseDollarsToCents,
  parseGrantCsv,
  rangeForDays,
  runPool,
  scheduleError,
  slugify,
  suggestChapterSlug,
  validateArcForm,
  validateChapterForm,
  validateEmailGrant,
  validateGrant,
  validateImageFile,
  validateRoadmapForm,
  validateVolumeForm,
  type ChapterForm,
  type RoadmapForm,
} from "../src/platform/admin/adminLogic";

const MB = 1024 * 1024;

describe("natural sort", () => {
  it("orders numbered filenames the way people count", () => {
    const names = ["page10.webp", "page2.webp", "Page1.webp", "page1b.webp", "page20.png", "cover.jpg"];
    expect(naturalSortByName(names.map((name) => ({ name }))).map((f) => f.name)).toEqual([
      "cover.jpg",
      "Page1.webp",
      "page1b.webp",
      "page2.webp",
      "page10.webp",
      "page20.png",
    ]);
  });

  it("handles zero padding and is deterministic for case-only differences", () => {
    expect(naturalCompare("001.webp", "2.webp")).toBeLessThan(0);
    expect(naturalCompare("10.webp", "9.webp")).toBeGreaterThan(0);
    const a = naturalSortByName([{ name: "a.png" }, { name: "A.png" }]).map((f) => f.name);
    const b = naturalSortByName([{ name: "A.png" }, { name: "a.png" }]).map((f) => f.name);
    expect(a).toEqual(b);
  });

  it("does not mutate the input", () => {
    const input = [{ name: "b" }, { name: "a" }];
    naturalSortByName(input);
    expect(input.map((f) => f.name)).toEqual(["b", "a"]);
  });
});

describe("slugs", () => {
  it("slugifies to the DB pattern", () => {
    expect(slugify("  The Awakening: Part II!  ")).toBe("the-awakening-part-ii");
    expect(slugify("Café — Über naïve")).toBe("cafe-uber-naive");
    expect(slugify("---")).toBe("");
    expect(isValidSlug(slugify("Hello   World"))).toBe(true);
  });

  it("caps length without a trailing hyphen", () => {
    const s = slugify("word ".repeat(60), 120);
    expect(s.length).toBeLessThanOrEqual(120);
    expect(s.endsWith("-")).toBe(false);
    expect(isValidSlug(s)).toBe(true);
  });

  it("suggests chapter slugs from number + title", () => {
    expect(suggestChapterSlug("3", "The Awakening")).toBe("chapter-3-the-awakening");
    expect(suggestChapterSlug("3.50", "Interlude")).toBe("chapter-3-5-interlude");
    expect(suggestChapterSlug("", "Prologue")).toBe("chapter-prologue");
    expect(normalizeChapterNumber("12.00")).toBe("12");
    expect(normalizeChapterNumber(7.25)).toBe("7.25");
  });

  it("validates slugs like the CHECK constraint", () => {
    expect(isValidSlug("chapter-1")).toBe(true);
    expect(isValidSlug("Chapter-1")).toBe(false);
    expect(isValidSlug("chapter--1")).toBe(false);
    expect(isValidSlug("-chapter")).toBe(false);
    expect(isValidSlug("")).toBe(false);
    expect(isValidSlug("a".repeat(121))).toBe(false);
    expect(isValidSlug("a".repeat(81), 80)).toBe(false);
  });
});

describe("chapter state", () => {
  const now = Date.parse("2026-11-26T12:00:00Z");
  it("derives draft / scheduled / published / archived", () => {
    expect(chapterState({ status: "draft", publish_at: null }, now)).toBe("draft");
    expect(chapterState({ status: "draft", publish_at: "2027-01-01T00:00:00Z" }, now)).toBe("draft");
    expect(chapterState({ status: "published", publish_at: "2026-12-01T00:00:00Z" }, now)).toBe("scheduled");
    expect(chapterState({ status: "published", publish_at: "2026-11-01T00:00:00Z" }, now)).toBe("published");
    expect(chapterState({ status: "published", publish_at: "2026-11-26T12:00:00Z" }, now)).toBe("published");
    expect(chapterState({ status: "archived", publish_at: "2027-01-01T00:00:00Z" }, now)).toBe("archived");
  });
});

describe("images", () => {
  it("detects spreads only when clearly wider than tall", () => {
    expect(detectSpread(3200, 2400)).toBe(true);
    expect(detectSpread(1200, 1000)).toBe(false); // exactly 1.2× is not a spread
    expect(detectSpread(1201, 1000)).toBe(true);
    expect(detectSpread(1600, 2400)).toBe(false);
    expect(detectSpread(null, 2400)).toBe(false);
    expect(detectSpread(0, 0)).toBe(false);
  });

  it("validates type and per-kind size limits like the Worker", () => {
    expect(validateImageFile({ name: "a.webp", type: "image/webp", size: 1000 }, "page")).toBeNull();
    expect(validateImageFile({ name: "a.gif", type: "image/gif", size: 1000 }, "page")).toMatch(/Unsupported/);
    expect(validateImageFile({ name: "a.png", type: "image/png", size: 0 }, "page")).toMatch(/empty/);
    expect(validateImageFile({ name: "a.png", type: "image/png", size: 25 * MB }, "page")).toBeNull();
    expect(validateImageFile({ name: "a.png", type: "image/png", size: 25 * MB + 1 }, "page")).toMatch(/Too large/);
    expect(validateImageFile({ name: "a.png", type: "image/png", size: 15 * MB + 1 }, "cover")).toMatch(/Too large/);
    expect(validateImageFile({ name: "a.png", type: "image/png", size: 25 * MB }, "artwork")).toBeNull();
  });

  it("infers a missing MIME type from the extension", () => {
    expect(effectiveImageType({ name: "x.AVIF", type: "" })).toBe("image/avif");
    expect(effectiveImageType({ name: "x.jpg", type: "" })).toBe("image/jpeg");
    expect(effectiveImageType({ name: "x.bin", type: "" })).toBe("");
    expect(validateImageFile({ name: "x.webp", type: "", size: 10 }, "page")).toBeNull();
  });
});

describe("dollars ↔ cents", () => {
  it("parses admin-entered dollars exactly", () => {
    expect(parseDollarsToCents("")).toEqual({ ok: true, cents: null });
    expect(parseDollarsToCents("1500")).toEqual({ ok: true, cents: 150000 });
    expect(parseDollarsToCents("$1,500.5")).toEqual({ ok: true, cents: 150050 });
    expect(parseDollarsToCents("0.1")).toEqual({ ok: true, cents: 10 });
    expect(parseDollarsToCents("19.99")).toEqual({ ok: true, cents: 1999 });
    expect(parseDollarsToCents("0")).toEqual({ ok: true, cents: 0 });
  });

  it("rejects negatives and junk", () => {
    expect(parseDollarsToCents("-5").ok).toBe(false);
    expect(parseDollarsToCents("1.234").ok).toBe(false);
    expect(parseDollarsToCents("abc").ok).toBe(false);
    expect(parseDollarsToCents("1,50").ok).toBe(false);
  });

  it("formats cents back for editing", () => {
    expect(centsToDollarsInput(null)).toBe("");
    expect(centsToDollarsInput(150000)).toBe("1500");
    expect(centsToDollarsInput(150050)).toBe("1500.50");
    expect(centsToDollarsInput(5)).toBe("0.05");
    expect(centsToDollarsInput("1999")).toBe("19.99");
  });
});

describe("datetime-local ↔ ISO", () => {
  it("round-trips through the local timezone", () => {
    const iso = new Date(2026, 11, 1, 9, 30).toISOString();
    expect(isoToLocalInput(iso)).toBe("2026-12-01T09:30");
    expect(localInputToIso("2026-12-01T09:30")).toBe(iso);
    const back = new Date(localInputToIso("2027-03-15T23:05")!);
    expect([back.getFullYear(), back.getMonth(), back.getDate(), back.getHours(), back.getMinutes()]).toEqual([
      2027, 2, 15, 23, 5,
    ]);
  });

  it("handles empty and invalid input", () => {
    expect(isoToLocalInput(null)).toBe("");
    expect(isoToLocalInput("nope")).toBe("");
    expect(localInputToIso("")).toBeNull();
    expect(localInputToIso("2026-02-31T10:00")).toBeNull();
    expect(localInputToIso("tomorrow")).toBeNull();
    expect(localInputToIso("2026-12-01T09:30:15")).toBe(new Date(2026, 11, 1, 9, 30, 15).toISOString());
  });

  it("requires a future time to schedule", () => {
    const now = new Date(2026, 10, 26, 12, 0).getTime();
    expect(scheduleError("", now)).toMatch(/Pick/);
    expect(scheduleError("2026-11-26T11:59", now)).toMatch(/future/);
    expect(scheduleError("2026-11-26T12:01", now)).toBeNull();
  });

  it("builds [from, to) ranges ending now", () => {
    const now = Date.parse("2026-11-26T00:00:00Z");
    expect(rangeForDays(30, now)).toEqual({ from: "2026-10-27T00:00:00.000Z", to: "2026-11-26T00:00:00.000Z" });
  });
});

describe("arrays and concurrency", () => {
  it("moves items", () => {
    expect(moveItem(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveItem(["a", "b", "c", "d"], 3, 0)).toEqual(["d", "a", "b", "c"]);
    expect(moveItem(["a", "b"], 0, 5)).toEqual(["a", "b"]);
  });

  it("chunks for the 300-id media URL limit", () => {
    const ids = Array.from({ length: 650 }, (_, i) => String(i));
    expect(chunk(ids, 300).map((c) => c.length)).toEqual([300, 300, 50]);
    expect(chunk([], 300)).toEqual([]);
  });

  it("runs at most N workers at once and survives failures", async () => {
    let active = 0;
    let peak = 0;
    const done: number[] = [];
    await runPool([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5 + (n % 3) * 3));
      active--;
      if (n === 4) throw new Error("boom");
      done.push(n);
    });
    expect(peak).toBe(3);
    expect(done.sort()).toEqual([1, 2, 3, 5, 6, 7]);
  });
});

describe("chapter form", () => {
  const good = (over: Partial<ChapterForm> = {}): ChapterForm => ({
    ...emptyChapterForm(),
    number: "3.5",
    title: "  Interlude  ",
    slug: "chapter-3-5-interlude",
    ...over,
  });

  it("defaults fail closed (premium, 3 preview pages, announced)", () => {
    const f = emptyChapterForm();
    expect(f.access_level).toBe("premium");
    expect(f.preview_pages).toBe("3");
    expect(f.announce).toBe(true);
  });

  it("maps a valid form to column values", () => {
    const r = validateChapterForm(good({ summary: " ", amazon_url: "https://amazon.com/dp/X", volume_id: "" }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.payload).toMatchObject({
      number: 3.5,
      title: "Interlude",
      summary: null,
      volume_id: null,
      preview_pages: 3,
      amazon_url: "https://amazon.com/dp/X",
      reading_direction: null,
      view_mode: null,
      free_from: null,
    });
  });

  it("mirrors the DB checks", () => {
    const bad = validateChapterForm(
      good({
        number: "1.234",
        title: "",
        slug: "Bad Slug",
        summary: "x".repeat(301),
        synopsis: "x".repeat(4001),
        content_warning: "x".repeat(301),
        preview_pages: "101",
        amazon_url: "http://amazon.com",
        free_from: "garbage",
      }),
    );
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(Object.keys(bad.errors).sort()).toEqual(
      ["amazon_url", "content_warning", "free_from", "number", "preview_pages", "slug", "summary", "synopsis", "title"].sort(),
    );
    expect(validateChapterForm(good({ number: "-1" })).ok).toBe(false);
    expect(validateChapterForm(good({ number: "0" })).ok).toBe(true);
    expect(validateChapterForm(good({ title: "x".repeat(160) })).ok).toBe(true);
    expect(validateChapterForm(good({ title: "x".repeat(161) })).ok).toBe(false);
    // char_length counts code points, not UTF-16 units
    expect(validateChapterForm(good({ summary: "😀".repeat(300) })).ok).toBe(true);
  });
});

describe("structure, grants, roadmap", () => {
  it("validates volumes and arcs", () => {
    expect(validateVolumeForm({ number: "0", title: "", synopsis: "", cover_asset_id: null, amazon_url: "" }).ok).toBe(false);
    const v = validateVolumeForm({ number: "2", title: " ", synopsis: "", cover_asset_id: null, amazon_url: "" });
    expect(v.ok && v.payload).toEqual({ number: 2, title: null, synopsis: null, cover_asset_id: null, amazon_url: null });
    expect(validateArcForm({ slug: "the-trial", title: "The Trial", description: "", sort: "" }).ok).toBe(true);
    expect(validateArcForm({ slug: "The Trial", title: "", description: "", sort: "x" }).ok).toBe(false);
  });

  it("validates complimentary grants", () => {
    const now = Date.parse("2026-11-26T12:00:00Z");
    expect(validateGrant("", "", now).ok).toBe(false);
    expect(validateGrant("x".repeat(201), "", now).ok).toBe(false);
    expect(validateGrant("Artist", "", now)).toEqual({ ok: true, reason: "Artist", ends_at: null });
    expect(validateGrant("Artist", "2020-01-01T00:00", now).ok).toBe(false);
    expect(grantActive({ revoked_at: null, starts_at: "2026-01-01T00:00:00Z", ends_at: null }, now)).toBe(true);
    expect(grantActive({ revoked_at: "2026-02-01T00:00:00Z", starts_at: "2026-01-01T00:00:00Z", ends_at: null }, now)).toBe(
      false,
    );
    expect(grantActive({ revoked_at: null, starts_at: "2026-01-01T00:00:00Z", ends_at: "2026-02-01T00:00:00Z" }, now)).toBe(
      false,
    );
  });

  it("stores roadmap amounts exactly as entered, in cents", () => {
    const base: RoadmapForm = {
      category: "funding_milestone",
      title: "Hire a colourist",
      body: "",
      status: "planned",
      goal: "5,000",
      current: "1250.50",
      amount_note: "",
      image_asset_id: null,
      sort: "",
      published: false,
    };
    const r = validateRoadmapForm(base);
    expect(r.ok && r.payload).toMatchObject({ goal_amount_cents: 500000, current_amount_cents: 125050, sort: 0, body: null });
    const none = validateRoadmapForm({ ...base, goal: "", current: "" });
    expect(none.ok && none.payload).toMatchObject({ goal_amount_cents: null, current_amount_cents: null });
    expect(validateRoadmapForm({ ...base, goal: "0" }).ok).toBe(false); // DB: goal > 0
    expect(validateRoadmapForm({ ...base, current: "-1" }).ok).toBe(false);
    expect(validateRoadmapForm({ ...base, current: "0" }).ok).toBe(true);
  });
});

describe("misc", () => {
  it("checks https URLs and emails", () => {
    expect(isHttpsUrl("https://www.kickstarter.com/projects/x")).toBe(true);
    expect(isHttpsUrl("http://x.com")).toBe(false);
    expect(isHttpsUrl("https://")).toBe(false);
    expect(isHttpsUrl(`https://x.com/${"a".repeat(500)}`)).toBe(false);
    expect(isValidEmail("support@example.com")).toBe(true);
    expect(isValidEmail("nope")).toBe(false);
  });

  it("reads metrics without inventing values", () => {
    expect(metricNumber(5)).toBe(5);
    expect(metricNumber("12")).toBe(12);
    expect(metricNumber(undefined)).toBeNull();
    expect(metricNumber(null)).toBeNull();
    expect(metricNumber("x")).toBeNull();
    expect(metricEntries({ usd: 499, eur: "x" })).toEqual([["usd", 499]]);
    expect(metricEntries(null)).toEqual([]);
    expect(metricEntries([1, 2])).toEqual([]);
  });

  it("gates the dashboard from my_admin_status (display only)", () => {
    const base = { pin_locked_until: null, unlocked_until: null };
    expect(gateFromStatus(null)).toBe("denied");
    expect(gateFromStatus({ ...base, is_admin_account: false, pin_set: false, is_admin: false })).toBe("denied");
    // First time: no PIN yet.
    expect(gateFromStatus({ ...base, is_admin_account: true, pin_set: false, is_admin: false })).toBe("setup");
    // Every session after: the PIN and the emailed code.
    expect(gateFromStatus({ ...base, is_admin_account: true, pin_set: true, is_admin: false })).toBe("unlock");
    expect(gateFromStatus({ ...base, is_admin_account: true, pin_set: true, is_admin: true, unlocked_until: "2026-12-05T20:00:00Z" }))
      .toBe("admin");
    // An answer from before the unlock migration (no pin_set) asks for setup, which the Worker then explains.
    expect(gateFromStatus({ is_admin_account: true, is_admin: false })).toBe("setup");
  });

  it("checks PINs and codes as typed, and turns weak PINs away", () => {
    expect(cleanPin("4815162")).toBe("4815162");
    for (const bad of ["481516", "48151623", "48151a2", " 4815162"]) expect(cleanPin(bad), bad).toBeNull();
    expect(cleanCode("1234 5678")).toBe("12345678");
    expect(cleanCode("1234-5678")).toBe("12345678");
    expect(cleanCode("1234567")).toBeNull();
    for (const weak of ["0000000", "7777777", "1234567", "7654321", "8901234", "3210987"]) expect(weakPin(weak), weak).toBe(true);
    for (const ok of ["4815162", "1234568", "2468024", "1122334"]) expect(weakPin(ok), ok).toBe(false);
  });

  it("explains each refused step in plain words", () => {
    expect(unlockErrorText({ code: "wrong_pin", details: { attemptsLeft: 1 } }))
      .toBe("That PIN isn't right. 1 try left, then it locks for 15 minutes.");
    expect(unlockErrorText({ code: "wrong_code", details: { attemptsLeft: 3 } })).toBe("That code isn't right. 3 tries left for this code.");
    expect(unlockErrorText({ code: "pin_locked", details: { lockedUntil: null } })).toMatch(/locked for 15 minutes/);
    expect(unlockErrorText({ code: "pin_locked", details: { lockedUntil: "2026-12-05T20:15:00Z" } })).toMatch(/locked until \S/);
    expect(unlockErrorText({ code: "code_too_soon", details: { retryAfter: 42 } })).toBe("A code was just sent. You can ask for another in 42 seconds.");
    expect(unlockErrorText({ code: "not_configured" })).toMatch(/email settings/);
    expect(unlockErrorText({ code: "code_expired", message: "That code has expired." })).toBe("That code has expired.");
    expect(unlockErrorText(null)).toBe("Something went wrong.");
  });
});

describe("premium grants by email and imports", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");

  it("validates an email grant; Substack carry-overs must end", () => {
    expect(validateEmailGrant(" Reader@Example.com ", "gift", "Birthday", "2027-01-01T00:00", now)).toMatchObject({
      ok: true, email: "reader@example.com", reason: "Birthday",
    });
    expect(validateEmailGrant("nope", "gift", "x", "", now)).toEqual({ ok: false, error: "Enter a valid email address." });
    expect(validateEmailGrant("a@b.co", "gift", "", "", now).ok).toBe(false);
    expect(validateEmailGrant("a@b.co", "substack_migration", "Paid on Substack", "", now)).toMatchObject({ ok: false });
    expect(validateEmailGrant("a@b.co", "founding_member", "Kickstarter", "", now)).toMatchObject({ ok: true, ends_at: null });
    expect(grantKindLabel("founding_member")).toBe("Founding member");
    expect(grantKindLabel("legacy")).toBe("legacy");
  });

  it("parses CSV with quotes, CRLF, a BOM and blank lines", () => {
    expect(parseCsv('\uFEFFemail,note\r\n"a@b.co","says ""hi"", twice"\r\n\r\nc@d.co,\n')).toEqual([
      ["email", "note"],
      ["a@b.co", 'says "hi", twice'],
      ["c@d.co", ""],
    ]);
  });

  it("reads a Substack-style export and reports, never guesses", () => {
    const csv = [
      "Email,Subscription expires at,Subscriber ID",
      "A@Example.com,2027-03-01,s1",
      "b@example.com,2027-04-15T10:00:00Z,s2",
      "not-an-email,2027-03-01,s3",
      "c@example.com,someday,s4",
      "d@example.com,2026-01-01,s5",
      "e@example.com,,s6",
      "f@example.com,2027-03-01,s1",
    ].join("\n");
    const { rows, problems } = parseGrantCsv(csv, { requireEnd: true, now });
    expect(rows).toEqual([
      { email: "a@example.com", ends_at: "2027-03-01T23:59:59.000Z", reference: "s1" },
      { email: "b@example.com", ends_at: "2027-04-15T10:00:00.000Z", reference: "s2" },
    ]);
    expect(problems).toEqual([
      { line: 4, error: "invalid email" },
      { line: 5, error: "unreadable end date \u201csomeday\u201d" },
      { line: 6, error: "end date has passed" },
      { line: 7, error: "missing end date" },
      { line: 8, error: "duplicate of an earlier row" },
    ]);
  });

  it("needs the columns it relies on, and caps the batch", () => {
    expect(parseGrantCsv("name\nAda", { requireEnd: false, now }).problems[0]?.error).toMatch(/No email column/);
    expect(parseGrantCsv("email\na@b.co", { requireEnd: true, now }).problems[0]?.error).toMatch(/No end-date column/);
    expect(parseGrantCsv("email\na@b.co", { requireEnd: false, now }).rows).toEqual([
      { email: "a@b.co", ends_at: null, reference: null },
    ]);
    const many = ["email", ...Array.from({ length: 3 }, (_, i) => `r${i}@b.co`)].join("\n");
    expect(parseGrantCsv(many, { requireEnd: false, now, maxRows: 2 }).problems[0]?.error).toMatch(/Too many rows \(3\)/);
    expect(parseGrantCsv("", { requireEnd: false, now }).problems[0]?.error).toBe("The file is empty.");
  });
});

describe("parseCountryCodes (where Premium is sold)", () => {
  it("accepts commas, spaces and lower case; reports anything that isn't a two-letter code", async () => {
    const { parseCountryCodes } = await import("../src/platform/admin/adminLogic");
    expect(parseCountryCodes("us, ca;sg\nZA  id us")).toEqual({ codes: ["CA", "ID", "SG", "US", "ZA"], bad: [] });
    expect(parseCountryCodes("USA, U, gb")).toEqual({ codes: ["GB"], bad: ["USA", "U"] });
    expect(parseCountryCodes("   ")).toEqual({ codes: [], bad: [] });
  });
});

describe("overview arithmetic (shown, never estimated)", () => {
  it("rates need a real denominator; money maps combine per currency", async () => {
    const { ratePercent, moneyCombine, moneyScale } = await import("../src/platform/admin/adminLogic");
    expect(ratePercent(1, 8)).toBe("12.5%");
    expect(ratePercent(2, 3)).toBe("66.7%");
    expect(ratePercent(0, 5)).toBe("0.0%");
    expect(ratePercent(3, 0)).toBeNull(); // no subscribers at the start: churn undefined, not 0
    expect(ratePercent(undefined, 5)).toBeNull();
    expect(moneyCombine([{ usd: 5449 }], [{ usd: 450 }, { usd: 1000 }])).toEqual({ usd: 3999 });
    expect(moneyCombine([{ usd: 100, eur: 50 }], [{ eur: 10 }])).toEqual({ usd: 100, eur: 40 });
    expect(moneyCombine([undefined], [undefined])).toEqual({});
    expect(moneyScale({ usd: 917 }, 12)).toEqual({ usd: 11004 });
  });
});

describe("subscriptionEndNote (Admin → Subscribers)", () => {
  const base = { current_period_end: "2026-12-26T00:00:00Z", cancel_at_period_end: false };
  it("a renewing subscription shows when its period ends", () => {
    expect(subscriptionEndNote(base)).toEqual({ label: "Period ends", at: base.current_period_end });
    expect(subscriptionEndNote({ ...base, cancel_at: null })).toEqual({ label: "Period ends", at: base.current_period_end });
  });
  it("cancel_at_period_end reads as ending at the period end", () => {
    expect(subscriptionEndNote({ ...base, cancel_at_period_end: true })).toEqual({ label: "Ends", at: base.current_period_end });
  });
  it("a billing-portal cancellation (cancel_at set, cancel_at_period_end false) reads as ending, on cancel_at", () => {
    expect(subscriptionEndNote({ ...base, cancel_at: "2026-12-26T00:00:00Z" })).toEqual({ label: "Ends", at: "2026-12-26T00:00:00Z" });
    expect(subscriptionEndNote({ ...base, cancel_at: "2026-12-10T00:00:00Z" })).toEqual({ label: "Ends", at: "2026-12-10T00:00:00Z" });
  });
});
