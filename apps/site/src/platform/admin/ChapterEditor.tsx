/**
 * Create / edit a chapter, control its release, and manage its pages.
 * Writes go straight to manga_chapters under the admin RLS policies; the
 * database CHECKs are the authority (the form mirrors them for early feedback).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import type { ArcRow, ChapterRow, VolumeRow } from "../types";
import { chapterLabel, formatDateTime, Loading, Notice } from "../ui";
import {
  CHAPTER_LIMITS,
  chapterRowToForm,
  chapterState,
  emptyChapterForm,
  isoToLocalInput,
  localInputToIso,
  localTimeZone,
  scheduleError,
  suggestChapterSlug,
  validateChapterForm,
  type ChapterForm,
  type ChapterFormErrors,
  type ChapterPayload,
} from "./adminLogic";
import {
  db,
  deleteAssetIfUnreferenced,
  deleteAssetQuietly,
  errorText,
  loadSeries,
  run,
  type SeriesRow,
} from "./adminDb";
import { CharCount, Field, ImagePicker, LiveStatus, StateBadge, useBeforeUnload, type StatusValue } from "./kit";
import { PagesManager } from "./PagesManager";
import { loadPublicSettings } from "../settings";

type Action = "create_draft" | "create_publish" | "create_schedule" | "save" | "schedule" | "publish" | "unpublish" | "archive" | "restore";

export function AdminChapterEditor() {
  const { id } = useParams();
  return <Editor key={id ?? "new"} id={id ?? null} />;
}

function Editor({ id }: { id: string | null }) {
  const navigate = useNavigate();
  const location = useLocation();
  const justCreated = (location.state as { created?: boolean } | null)?.created === true;
  const isNew = id === null;
  const tz = localTimeZone();

  const [series, setSeries] = useState<SeriesRow | null>(null);
  const [volumes, setVolumes] = useState<VolumeRow[]>([]);
  const [arcs, setArcs] = useState<ArcRow[]>([]);
  const [row, setRow] = useState<ChapterRow | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const [form, setForm] = useState<ChapterForm>(emptyChapterForm);
  const [savedForm, setSavedForm] = useState<ChapterForm>(emptyChapterForm);
  const [slugTouched, setSlugTouched] = useState(false);
  const [errors, setErrors] = useState<ChapterFormErrors>({});
  const [scheduleAt, setScheduleAt] = useState("");
  const [scheduleErr, setScheduleErr] = useState<string | null>(null);
  const [status, setStatus] = useState<StatusValue>(() =>
    justCreated ? { kind: "ok", text: "Chapter created. You can add pages below." } : null,
  );
  const [busy, setBusy] = useState(false);
  const [pageCount, setPageCount] = useState(0);
  // Premium (subscription checkout) on or off; null until the settings are read.
  const [premiumOn, setPremiumOn] = useState<boolean | null>(null);

  const load = useCallback(async (alive: () => boolean = () => true) => {
    setLoadError(null);
    try {
      const s = await loadSeries();
      const c = db();
      const settings = await loadPublicSettings().catch(() => ({}) as Record<string, unknown>);
      if (!alive()) return;
      const premium = (settings as { premium_enabled?: unknown }).premium_enabled === true;
      setPremiumOn(premium);
      if (!id && !premium) {
        // While Premium is off nobody can subscribe, so a new chapter starts free for everyone.
        const f: ChapterForm = { ...emptyChapterForm(), access_level: "free" };
        setForm(f);
        setSavedForm(f);
      }
      const [vols, arcList, chapter] = await Promise.all([
        run<VolumeRow[]>(c.from("manga_volumes").select("*").eq("series_id", s.id).order("number")),
        run<ArcRow[]>(c.from("manga_arcs").select("*").eq("series_id", s.id).order("sort").order("title")),
        id
          ? run<ChapterRow | null>(c.from("manga_chapters").select("*").eq("id", id).maybeSingle())
          : Promise.resolve(null),
      ]);
      if (!alive()) return;
      setSeries(s);
      setVolumes(vols ?? []);
      setArcs(arcList ?? []);
      if (id) {
        if (!chapter) {
          setLoadError("This chapter doesn't exist (or your session can't see it).");
        } else {
          applyRow(chapter);
        }
      }
      setLoaded(true);
    } catch (e) {
      if (alive()) setLoadError(errorText(e));
    }
  }, [id]);

  function applyRow(chapter: ChapterRow) {
    const f = chapterRowToForm(chapter);
    setRow(chapter);
    setForm(f);
    setSavedForm(f);
    setSlugTouched(true);
    setPageCount(chapter.page_count);
    const t = chapter.publish_at ? Date.parse(chapter.publish_at) : NaN;
    setScheduleAt(Number.isFinite(t) && t > Date.now() ? isoToLocalInput(chapter.publish_at) : "");
  }

  useEffect(() => {
    // A superseded load (React runs effects twice in development, or the id
    // changed) must not overwrite a form that is already being edited.
    let alive = true;
    void load(() => alive);
    return () => {
      alive = false;
    };
  }, [load]);

  const dirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(savedForm), [form, savedForm]);
  useBeforeUnload(dirty);

  const set = <K extends keyof ChapterForm>(key: K, value: ChapterForm[K]) => {
    setForm((prev) => {
      const next = { ...prev, [key]: value };
      if (isNew && !slugTouched && (key === "number" || key === "title")) {
        next.slug = suggestChapterSlug(next.number, next.title);
      }
      return next;
    });
    if (errors[key]) setErrors((e) => ({ ...e, [key]: undefined }));
  };

  const state = row ? chapterState(row) : "draft";

  const validated = (): ChapterPayload | null => {
    const v = validateChapterForm(form);
    if (!v.ok) {
      setErrors(v.errors);
      setStatus({ kind: "error", text: "Fix the highlighted fields first." });
      return null;
    }
    setErrors({});
    return v.payload;
  };

  const confirmFor = (action: Action, when: string | null): boolean => {
    const name = form.title.trim() ? `"${form.title.trim()}"` : "this chapter";
    const noPages = pageCount === 0 ? "\n\nNote: this chapter has no pages yet." : "";
    switch (action) {
      case "create_publish":
      case "publish":
        return window.confirm(`Publish ${name} now? Readers will see it immediately.${noPages}`);
      case "create_schedule":
      case "schedule":
        return window.confirm(
          `Schedule ${name} for ${when ? formatDateTime(when) : "?"} (${tz})? It becomes visible automatically at that time.` +
            (state === "published" ? "\n\nIt is currently live and will be hidden until then." : "") +
            noPages,
        );
      case "unpublish":
        return window.confirm(`Unpublish ${name}? It will be hidden from readers and return to draft.`);
      case "archive":
        return window.confirm(
          `Archive ${name}? It will be hidden from readers. You can restore it as a draft later.`,
        );
      default:
        return true;
    }
  };

  const perform = async (action: Action) => {
    if (busy) return;
    setScheduleErr(null);
    const statusOnly = action === "unpublish" || action === "archive" || action === "restore";
    const payload = statusOnly ? null : validated();
    if (!statusOnly && !payload) return;

    let change: { status: ChapterRow["status"]; publish_at?: string | null } | null = null;
    let when: string | null = null;
    if (action === "schedule" || action === "create_schedule") {
      const err = scheduleError(scheduleAt);
      if (err) {
        setScheduleErr(err);
        setStatus({ kind: "error", text: err });
        return;
      }
      when = localInputToIso(scheduleAt);
      change = { status: "published", publish_at: when };
    } else if (action === "publish" || action === "create_publish") {
      when = new Date().toISOString();
      change = { status: "published", publish_at: when };
    } else if (action === "create_draft") {
      change = { status: "draft", publish_at: null };
    } else if (action === "unpublish" || action === "restore") {
      change = { status: "draft" };
    } else if (action === "archive") {
      change = { status: "archived" };
    }
    if (!confirmFor(action, when)) return;

    setBusy(true);
    setStatus({ kind: "busy", text: "Saving…" });
    try {
      const c = db();
      if (isNew) {
        if (!series || !payload) throw new Error("The series isn't loaded yet.");
        const created = await run<ChapterRow>(
          c
            .from("manga_chapters")
            .insert({ ...payload, series_id: series.id, ...(change ?? { status: "draft", publish_at: null }) })
            .select("*")
            .single(),
        );
        setSavedForm(form); // allow navigation without the unsaved-changes prompt
        navigate(`/admin/chapters/${created.id}`, { replace: true, state: { created: true } });
        return;
      }
      if (!id || !row) return;
      const previousCover = row.cover_asset_id;
      const updated = await run<ChapterRow>(
        c
          .from("manga_chapters")
          .update({ ...(payload ?? {}), ...(change ?? {}) })
          .eq("id", id)
          .select("*")
          .single(),
      );
      if (statusOnly) {
        // Keep any unsaved form edits; only the release state changed.
        setRow(updated);
      } else {
        applyRow(updated);
      }
      if (previousCover && previousCover !== updated.cover_asset_id) void deleteAssetIfUnreferenced(previousCover);
      setStatus({ kind: "ok", text: successText(action, updated) });
    } catch (e) {
      setStatus({ kind: "error", text: `Not saved: ${errorText(e)}` });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!row || row.status !== "draft") return;
    if (!window.confirm(`Delete the draft "${row.title}" and all of its pages? This can't be undone.`)) return;
    setBusy(true);
    setStatus({ kind: "busy", text: "Deleting…" });
    try {
      const c = db();
      const pages = await run<Array<{ asset_id: string }>>(
        c.from("manga_chapter_pages").select("asset_id").eq("chapter_id", row.id),
      );
      const deleted = await run<Array<{ id: string }>>(c.from("manga_chapters").delete().eq("id", row.id).select("id"));
      if (!deleted || deleted.length === 0) {
        throw new Error("Only drafts can be deleted. Reload to see the chapter's current state.");
      }
      // Page rows went with the chapter; now remove their images.
      for (const p of pages ?? []) await deleteAssetQuietly(p.asset_id);
      if (row.cover_asset_id) await deleteAssetIfUnreferenced(row.cover_asset_id);
      setSavedForm(form);
      navigate("/admin/chapters", { replace: true });
    } catch (e) {
      setStatus({ kind: "error", text: `Not deleted: ${errorText(e)}` });
      setBusy(false);
    }
  };

  if (loadError) {
    return (
      <div>
        <p>
          <Link to="/admin/chapters">← All chapters</Link>
        </p>
        <Notice kind="error">{loadError}</Notice>
      </div>
    );
  }
  if (!loaded) return <Loading label="Loading chapter…" />;

  const seriesDir = series?.default_reading_direction === "ltr" ? "left to right" : "right to left";
  const seriesView = series?.default_view_mode === "vertical" ? "vertical scroll" : "paged";

  return (
    <div className="adm-editor">
      <p>
        <Link to="/admin/chapters">← All chapters</Link>
      </p>
      <div className="adm-toolbar">
        <h2 className="adm-h2">{isNew ? "New chapter" : `${chapterLabel(row?.number ?? 0)}: ${row?.title ?? ""}`}</h2>
        {row ? <StateBadge state={state} /> : null}
        {row ? (
          <a
            className="eu-btn eu-btn--plain eu-btn--sm"
            href={`/manga/read/${encodeURIComponent(row.slug)}?preview=1`}
            target="_blank"
            rel="noopener noreferrer"
          >
            Preview as reader ↗
          </a>
        ) : null}
      </div>

      <form
        className="adm-editor__grid"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void perform(isNew ? "create_draft" : "save");
        }}
      >
        <div className="adm-editor__main">
          <fieldset className="pf-panel adm-fieldset">
            <legend>Details</legend>
            <div className="adm-row-2">
              <Field label="Number" error={errors.number} hint="e.g. 3 or 3.5">
                {(p) => (
                  <input
                    {...p}
                    className="pf-input"
                    inputMode="decimal"
                    value={form.number}
                    onChange={(e) => set("number", e.target.value)}
                    required
                  />
                )}
              </Field>
              <Field
                label="Slug"
                error={errors.slug}
                hint={isNew ? "Used in the reader URL. Suggested from number + title." : "Changing it breaks old links."}
              >
                {(p) => (
                  <span className="adm-input-row">
                    <input
                      {...p}
                      className="pf-input"
                      value={form.slug}
                      maxLength={CHAPTER_LIMITS.slug}
                      onChange={(e) => {
                        setSlugTouched(true);
                        set("slug", e.target.value.toLowerCase());
                      }}
                      spellCheck={false}
                      autoCapitalize="none"
                      required
                    />
                    <button
                      type="button"
                      className="eu-btn eu-btn--plain eu-btn--sm"
                      onClick={() => {
                        setSlugTouched(true);
                        set("slug", suggestChapterSlug(form.number, form.title));
                      }}
                    >
                      Suggest
                    </button>
                  </span>
                )}
              </Field>
            </div>
            <Field
              label="Title"
              error={errors.title}
              extra={<CharCount value={form.title} max={CHAPTER_LIMITS.title} />}
            >
              {(p) => (
                <input {...p} className="pf-input" value={form.title} onChange={(e) => set("title", e.target.value)} required />
              )}
            </Field>
            <Field
              label="Summary"
              hint="One or two lines for cards and lists."
              error={errors.summary}
              extra={<CharCount value={form.summary} max={CHAPTER_LIMITS.summary} />}
            >
              {(p) => (
                <textarea
                  {...p}
                  className="pf-textarea adm-textarea--short"
                  value={form.summary}
                  onChange={(e) => set("summary", e.target.value)}
                />
              )}
            </Field>
            <Field
              label="Synopsis"
              error={errors.synopsis}
              extra={<CharCount value={form.synopsis} max={CHAPTER_LIMITS.synopsis} />}
            >
              {(p) => (
                <textarea {...p} className="pf-textarea" value={form.synopsis} onChange={(e) => set("synopsis", e.target.value)} />
              )}
            </Field>
            <div className="adm-row-2">
              <Field label="Volume" hint={volumes.length === 0 ? "Add volumes under Structure." : undefined}>
                {(p) => (
                  <select {...p} className="pf-select" value={form.volume_id} onChange={(e) => set("volume_id", e.target.value)}>
                    <option value="">None</option>
                    {volumes.map((v) => (
                      <option key={v.id} value={v.id}>
                        Volume {v.number}
                        {v.title ? `: ${v.title}` : ""}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <Field label="Arc" hint={arcs.length === 0 ? "Add arcs under Structure." : undefined}>
                {(p) => (
                  <select {...p} className="pf-select" value={form.arc_id} onChange={(e) => set("arc_id", e.target.value)}>
                    <option value="">None</option>
                    {arcs.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.title}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            </div>
            <ImagePicker
              label="Cover"
              kind="cover"
              assetId={form.cover_asset_id}
              onChange={(v) => set("cover_asset_id", v)}
              hint="WebP, JPEG, PNG or AVIF, up to 15 MB. Shown publicly once the chapter is released or announced."
            />
          </fieldset>

          <fieldset className="pf-panel adm-fieldset">
            <legend>Access</legend>
            <div className="adm-radio-row" role="radiogroup" aria-label="Access level">
              <label className="pf-check">
                <input
                  type="radio"
                  name="access_level"
                  checked={form.access_level === "premium"}
                  onChange={() => set("access_level", "premium")}
                />
                <span>Premium (subscribers; preview pages are free)</span>
              </label>
              <label className="pf-check">
                <input
                  type="radio"
                  name="access_level"
                  checked={form.access_level === "free"}
                  onChange={() => set("access_level", "free")}
                />
                <span>Free for everyone</span>
              </label>
            </div>
            {premiumOn === false && form.access_level === "premium" ? (
              <Notice kind="warn">
                Premium is switched off, so nobody can subscribe yet: readers will see only this chapter&apos;s free
                preview pages. Choose <strong>Free for everyone</strong> to let every reader read it all.
              </Notice>
            ) : null}
            <div className="adm-row-2">
              <Field label="Preview pages" hint="Free pages before the paywall (0–100)." error={errors.preview_pages}>
                {(p) => (
                  <input
                    {...p}
                    className="pf-input"
                    type="number"
                    min={0}
                    max={100}
                    step={1}
                    value={form.preview_pages}
                    onChange={(e) => set("preview_pages", e.target.value)}
                    disabled={form.access_level === "free"}
                  />
                )}
              </Field>
              <Field label={`Free from (${tz})`} hint="Optional: a premium chapter becomes free at this time." error={errors.free_from}>
                {(p) => (
                  <input
                    {...p}
                    className="pf-input"
                    type="datetime-local"
                    value={form.free_from}
                    onChange={(e) => set("free_from", e.target.value)}
                    disabled={form.access_level === "free"}
                  />
                )}
              </Field>
            </div>
          </fieldset>

          <fieldset className="pf-panel adm-fieldset">
            <legend>Content &amp; reading</legend>
            <label className="pf-check">
              <input type="checkbox" checked={form.mature} onChange={(e) => set("mature", e.target.checked)} />
              <span>Mature content (readers confirm before reading)</span>
            </label>
            <Field
              label="Content warning"
              error={errors.content_warning}
              extra={<CharCount value={form.content_warning} max={CHAPTER_LIMITS.contentWarning} />}
            >
              {(p) => (
                <input
                  {...p}
                  className="pf-input"
                  value={form.content_warning}
                  onChange={(e) => set("content_warning", e.target.value)}
                />
              )}
            </Field>
            <div className="adm-row-2">
              <Field label="Reading direction">
                {(p) => (
                  <select
                    {...p}
                    className="pf-select"
                    value={form.reading_direction}
                    onChange={(e) => set("reading_direction", e.target.value as ChapterForm["reading_direction"])}
                  >
                    <option value="">Series default ({seriesDir})</option>
                    <option value="rtl">Right to left</option>
                    <option value="ltr">Left to right</option>
                  </select>
                )}
              </Field>
              <Field label="View mode">
                {(p) => (
                  <select
                    {...p}
                    className="pf-select"
                    value={form.view_mode}
                    onChange={(e) => set("view_mode", e.target.value as ChapterForm["view_mode"])}
                  >
                    <option value="">Series default ({seriesView})</option>
                    <option value="paged">Paged</option>
                    <option value="vertical">Vertical scroll</option>
                  </select>
                )}
              </Field>
            </div>
          </fieldset>

          <fieldset className="pf-panel adm-fieldset">
            <legend>Links &amp; promotion</legend>
            <Field label="Amazon link" hint="Optional. Must start with https://" error={errors.amazon_url}>
              {(p) => (
                <input
                  {...p}
                  className="pf-input"
                  type="url"
                  inputMode="url"
                  value={form.amazon_url}
                  maxLength={CHAPTER_LIMITS.amazonUrl}
                  onChange={(e) => set("amazon_url", e.target.value)}
                />
              )}
            </Field>
            <label className="pf-check">
              <input type="checkbox" checked={form.featured} onChange={(e) => set("featured", e.target.checked)} />
              <span>Featured</span>
            </label>
            <label className="pf-check">
              <input type="checkbox" checked={form.announce} onChange={(e) => set("announce", e.target.checked)} />
              <span>Announce before release (shows title, summary and cover as “coming soon” while scheduled)</span>
            </label>
          </fieldset>
        </div>

        <aside className="adm-editor__side">
          <div className="pf-panel adm-publish">
            <h3 className="adm-h3">Release</h3>
            {row ? (
              <p className="adm-publish__state">
                <StateBadge state={state} />{" "}
                {state === "scheduled" && row.publish_at ? `Releases ${formatDateTime(row.publish_at)}` : null}
                {state === "published" && row.publish_at ? `Released ${formatDateTime(row.publish_at)}` : null}
              </p>
            ) : (
              <p className="pf-hint">New chapters start as drafts unless you publish or schedule them.</p>
            )}
            <p className="pf-hint">Times are in your timezone: {tz}.</p>

            <div className="pf-actions">
              <button type="submit" className="eu-btn eu-btn--blue eu-btn--sm" disabled={busy}>
                {isNew ? "Save draft" : "Save changes"}
              </button>
              {dirty && !isNew ? <span className="pf-hint">Unsaved changes</span> : null}
            </div>

            {state !== "archived" ? (
              <>
                <Field label={`Release at (${tz})`} error={scheduleErr ?? undefined}>
                  {(p) => (
                    <input
                      {...p}
                      className="pf-input"
                      type="datetime-local"
                      value={scheduleAt}
                      onChange={(e) => {
                        setScheduleAt(e.target.value);
                        setScheduleErr(null);
                      }}
                    />
                  )}
                </Field>
                <div className="pf-actions">
                  <button
                    type="button"
                    className="eu-btn eu-btn--purple eu-btn--sm"
                    disabled={busy}
                    onClick={() => void perform(isNew ? "create_schedule" : "schedule")}
                  >
                    {state === "scheduled" ? "Reschedule" : "Schedule"}
                  </button>
                  {state !== "published" ? (
                    <button
                      type="button"
                      className="eu-btn eu-btn--red eu-btn--sm"
                      disabled={busy}
                      onClick={() => void perform(isNew ? "create_publish" : "publish")}
                    >
                      Publish now
                    </button>
                  ) : null}
                </div>
              </>
            ) : null}

            {row ? (
              <div className="pf-actions adm-publish__secondary">
                {state === "published" || state === "scheduled" ? (
                  <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" disabled={busy} onClick={() => void perform("unpublish")}>
                    Unpublish
                  </button>
                ) : null}
                {state === "archived" ? (
                  <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" disabled={busy} onClick={() => void perform("restore")}>
                    Restore as draft
                  </button>
                ) : (
                  <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" disabled={busy} onClick={() => void perform("archive")}>
                    Archive
                  </button>
                )}
                {row.status === "draft" ? (
                  <button type="button" className="eu-btn eu-btn--ghost eu-btn--sm adm-danger" disabled={busy} onClick={() => void remove()}>
                    Delete draft
                  </button>
                ) : null}
              </div>
            ) : null}
            <LiveStatus status={status} />
          </div>
        </aside>
      </form>

      {row ? (
        <PagesManager chapter={row} onCountChange={setPageCount} />
      ) : (
        <p className="pf-muted adm-section">Save the chapter to start adding pages.</p>
      )}
    </div>
  );
}

function successText(action: Action, row: ChapterRow): string {
  switch (action) {
    case "schedule":
      return `Scheduled for ${formatDateTime(row.publish_at)}.`;
    case "publish":
      return "Published. Readers can see it now.";
    case "unpublish":
      return "Unpublished. It's a draft again.";
    case "archive":
      return "Archived.";
    case "restore":
      return "Restored as a draft.";
    default:
      return "Saved.";
  }
}
