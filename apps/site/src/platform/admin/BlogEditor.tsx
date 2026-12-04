/**
 * /admin/blog/new and /admin/blog/:id: write, preview, publish and unpublish a
 * blog post. Writes go straight to public.blog_posts under the admin RLS
 * policies (blogDb.ts); the table's CHECKs are the authority and the form
 * mirrors them for early feedback (blogEditorLogic.ts). The preview renders the
 * public article component itself, with signed admin URLs for images that
 * aren't public yet.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useBlocker, useLocation, useNavigate, useParams } from "react-router-dom";
import { cards } from "@euphoria/core/cards";
import { parseBlocks, postAssetIds, type BlogPostRow, type BlogStatus } from "../../blog/blogLogic";
import { ArticlePost, RestrictedArchive } from "../../pages/BlogPost";
import { Badge, formatDateTime, Loading, Notice } from "../ui";
import { deleteAssetIfUnreferenced, errorText } from "./adminDb";
import {
  createBlogPost,
  deleteBlogDraft,
  listBlogPosts,
  loadBlogPost,
  setBlogPostStatus,
  updateBlogPost,
  type BlogListRow,
} from "./blogDb";
import {
  addBlock,
  BLOCK_LABEL,
  BLOG_LIMITS,
  BLOG_STATUS_LABEL,
  droppedAssets,
  emptyBlogForm,
  formToPost,
  headingsOf,
  moveBlock,
  newFeatured,
  newLink,
  nextFreeNumber,
  removeBlock,
  rowToForm,
  sameForm,
  suggestBlogSlug,
  TONE_SWATCHES,
  updateBlock,
  validateBlogForm,
  type BlockDraft,
  type BlockError,
  type BlockKind,
  type BlockPatch,
  type BlogForm,
  type BlogFormErrors,
  type FeaturedDraft,
  type LinkDraft,
} from "./blogEditorLogic";
import { CharCount, Field, FieldError, ImagePicker, LiveStatus, useAssetUrls, useBeforeUnload, type StatusValue } from "./kit";

const CARD_BY_NAME = new Map(cards.map((c) => [c.name, c] as const));
const CARD_NAMES = [...CARD_BY_NAME.keys()].sort((a, b) => a.localeCompare(b));
const isCard = (name: string): boolean => CARD_BY_NAME.has(name);

const ADD_KINDS: readonly BlockKind[] = ["p", "h2", "pull", "img"];

type Action = "save" | "publish" | "unpublish";

/** Asset ids a saved row uses (its cover and body images). */
function rowAssets(row: BlogPostRow | null): string[] {
  return row ? postAssetIds({ coverAssetId: row.cover_asset_id, blocks: parseBlocks(row.blocks) }) : [];
}

export function AdminBlogEditor() {
  const { id } = useParams();
  return <Editor key={id ?? "new"} id={id ?? null} />;
}

function Editor({ id }: { id: string | null }) {
  const navigate = useNavigate();
  const location = useLocation();
  const created = (location.state as { created?: BlogStatus } | null)?.created;
  const isNew = id === null;
  const titleId = useId();

  const [others, setOthers] = useState<BlogListRow[]>([]);
  const [row, setRow] = useState<BlogPostRow | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [form, setForm] = useState<BlogForm>(() => emptyBlogForm(1));
  const [saved, setSaved] = useState<BlogForm>(form);
  const [slugTouched, setSlugTouched] = useState(!isNew);
  const [errors, setErrors] = useState<BlogFormErrors>({});
  const [status, setStatus] = useState<StatusValue>(() =>
    created === "published"
      ? { kind: "ok", text: "Post created and published." }
      : created === "draft"
        ? { kind: "ok", text: "Draft created." }
        : null,
  );
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const apply = useCallback((r: BlogPostRow) => {
    const f = rowToForm(r);
    setRow(r);
    setForm(f);
    setSaved(f);
    setSlugTouched(true);
  }, []);

  const load = useCallback(async (alive: () => boolean = () => true) => {
    setLoadError(null);
    try {
      const [list, current] = await Promise.all([listBlogPosts(), id ? loadBlogPost(id) : Promise.resolve(null)]);
      if (!alive()) return;
      setOthers((list ?? []).filter((r) => r.id !== id));
      if (id) {
        if (!current) {
          setLoadError("This post doesn't exist (or your session can't see it).");
          return;
        }
        apply(current);
      } else {
        const f = emptyBlogForm(nextFreeNumber((list ?? []).map((r) => Number(r.number))));
        setForm(f);
        setSaved(f);
      }
      setLoaded(true);
    } catch (e) {
      if (alive()) setLoadError(errorText(e));
    }
  }, [id, apply]);

  useEffect(() => {
    // A superseded load (React runs effects twice in development, or the id
    // changed) must not overwrite a form that is already being edited.
    let alive = true;
    void load(() => alive);
    return () => {
      alive = false;
    };
  }, [load]);

  // ── Unsaved changes: the tab (beforeunload) and in-app navigation (useBlocker) ──
  const dirty = loaded && !sameForm(form, saved);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const leaving = useRef(false);
  useBeforeUnload(dirty);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      !leaving.current && dirtyRef.current && currentLocation.pathname !== nextLocation.pathname,
  );
  const stayRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (blocker.state === "blocked") stayRef.current?.focus();
  }, [blocker.state]);

  const previewPost = useMemo(() => formToPost(form), [form]);
  const { urls } = useAssetUrls(preview ? postAssetIds(previewPost) : []);

  const takenSlugs = useMemo(() => new Set(others.map((r) => r.slug)), [others]);
  const takenNumbers = useMemo(() => new Set(others.map((r) => Number(r.number))), [others]);
  const headings = useMemo(() => headingsOf(form.blocks), [form.blocks]);

  if (loadError) {
    return (
      <div>
        <p>
          <Link to="/admin/blog">← All posts</Link>
        </p>
        <Notice kind="error">{loadError}</Notice>
        <p>
          <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" onClick={() => void load()}>
            Try again
          </button>
        </p>
      </div>
    );
  }
  if (!loaded) return <Loading label="Loading post…" />;

  const rowStatus: BlogStatus = row?.status ?? "draft";
  const published = rowStatus === "published";
  const article = form.kind === "article";

  // ── Editing ────────────────────────────────────────────────────────────────

  const set = <K extends keyof BlogForm>(key: K, value: BlogForm[K]) => {
    setForm((prev) => {
      const next = { ...prev, [key]: value };
      if (key === "title" && !slugTouched) next.slug = suggestBlogSlug(String(value));
      return next;
    });
    if (errors[key as keyof BlogFormErrors] !== undefined) setErrors((e) => ({ ...e, [key]: undefined }));
  };

  const setBlocks = (fn: (blocks: BlockDraft[]) => BlockDraft[]) => setForm((f) => ({ ...f, blocks: fn(f.blocks) }));
  const setFeatured = (fn: (list: FeaturedDraft[]) => FeaturedDraft[]) => setForm((f) => ({ ...f, featured: fn(f.featured) }));
  const setLinks = (fn: (list: LinkDraft[]) => LinkDraft[]) => setForm((f) => ({ ...f, ctaLinks: fn(f.ctaLinks) }));

  const savedAssets = rowAssets(row);
  const removeBlockAt = (index: number) => {
    const b = form.blocks[index];
    // An image uploaded for this block but never saved goes with it (only if nothing else uses it).
    if (b?.kind === "img" && b.asset !== null && !savedAssets.includes(b.asset)) void deleteAssetIfUnreferenced(b.asset);
    setBlocks((list) => removeBlock(list, index));
  };

  // ── Saving ─────────────────────────────────────────────────────────────────

  const perform = async (action: Action) => {
    if (busy) return;
    setConfirmDelete(false);
    if (action === "unpublish") {
      if (!row) return;
      setBusy(true);
      setStatus({ kind: "busy", text: "Unpublishing…" });
      try {
        // Keep any unsaved edits in the form; only the status changes.
        setRow(await setBlogPostStatus(row.id, "draft"));
        setStatus({ kind: "ok", text: "Unpublished. It's a draft again and no longer on the blog." });
      } catch (e) {
        setStatus({ kind: "error", text: `Not unpublished: ${errorText(e)}` });
      } finally {
        setBusy(false);
      }
      return;
    }

    const target: BlogStatus = action === "publish" || published ? "published" : "draft";
    const v = validateBlogForm(form, {
      intent: target === "published" ? "publish" : "draft",
      isCard,
      takenSlugs,
      takenNumbers,
    });
    if (!v.ok) {
      setErrors(v.errors);
      setPreview(false);
      setStatus({
        kind: "error",
        text: v.count === 1 ? "Fix the highlighted field first." : `Fix the ${v.count} highlighted fields first.`,
      });
      return;
    }
    setErrors({});
    setBusy(true);
    setStatus({ kind: "busy", text: action === "publish" ? "Publishing…" : "Saving…" });
    try {
      if (isNew) {
        const createdRow = await createBlogPost(v.payload, target);
        leaving.current = true; // the new post's own address; nothing is lost
        navigate(`/admin/blog/${createdRow.id}`, { replace: true, state: { created: target } });
        return;
      }
      if (!row) return;
      const before = rowAssets(row);
      const updated = await updateBlogPost(row.id, v.payload, action === "publish" ? "published" : undefined);
      apply(updated);
      for (const asset of droppedAssets(before, rowAssets(updated))) void deleteAssetIfUnreferenced(asset);
      setStatus({
        kind: "ok",
        text:
          action === "publish"
            ? "Published. It's on the blog now."
            : published
              ? "Saved. The live post is updated."
              : "Draft saved.",
      });
    } catch (e) {
      setStatus({ kind: "error", text: `Not saved: ${errorText(e)}` });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!row || rowStatus !== "draft" || busy) return;
    setBusy(true);
    setStatus({ kind: "busy", text: "Deleting…" });
    try {
      await deleteBlogDraft(row.id);
      for (const asset of rowAssets(row)) void deleteAssetIfUnreferenced(asset);
      leaving.current = true;
      navigate("/admin/blog", { replace: true });
    } catch (e) {
      setStatus({ kind: "error", text: `Not deleted: ${errorText(e)}` });
      setConfirmDelete(false);
      setBusy(false);
    }
  };

  const blockErrors = errors.blocks ?? {};
  const featuredErrors = errors.featured ?? {};
  const linkErrors = errors.links ?? {};

  return (
    <div className="adm-editor adm-blog-editor">
      <p>
        <Link to="/admin/blog">← All posts</Link>
      </p>
      <div className="adm-toolbar">
        <h2 className="adm-h2" id={titleId}>
          {isNew ? "New post" : `Entry ${String(row?.number ?? "").padStart(2, "0")}: ${row?.title ?? ""}`}
        </h2>
        {row ? (
          <Badge tone={published ? "new" : "draft"}>{BLOG_STATUS_LABEL[rowStatus]}</Badge>
        ) : null}
      </div>

      {blocker.state === "blocked" ? (
        <div className="adm-sticky-bar adm-blog-leave" role="alertdialog" aria-label="Unsaved changes">
          <span>
            <strong>You have unsaved changes.</strong> Leave this post without saving them?
          </span>
          <button ref={stayRef} type="button" className="eu-btn eu-btn--plain eu-btn--sm" onClick={() => blocker.reset?.()}>
            Stay and keep editing
          </button>
          <button type="button" className="eu-btn eu-btn--ghost eu-btn--sm adm-danger" onClick={() => blocker.proceed?.()}>
            Leave without saving
          </button>
        </div>
      ) : null}

      <form
        className="adm-editor__grid"
        noValidate
        aria-labelledby={titleId}
        onSubmit={(e) => {
          e.preventDefault();
          void perform("save");
        }}
      >
        <div className="adm-editor__main">
          {preview ? (
            <section className="adm-blog-preview" aria-label="Preview">
              <p className="pf-hint">
                Preview: the post as readers will see it{published ? "" : " once it's published"}. Its links lead away
                from the editor.
              </p>
              <div className="adm-blog-preview__frame">
                {previewPost.kind === "restricted" ? (
                  <RestrictedArchive post={previewPost} preview />
                ) : (
                  <ArticlePost post={previewPost} imageUrl={(asset) => urls[asset]} preview />
                )}
              </div>
            </section>
          ) : (
            <>
              <fieldset className="pf-panel adm-fieldset">
                <legend>Details</legend>
                <Field label="Title" error={errors.title} extra={<CharCount value={form.title} max={BLOG_LIMITS.title} />}>
                  {(p) => (
                    <input {...p} className="pf-input" value={form.title} onChange={(e) => set("title", e.target.value)} required />
                  )}
                </Field>
                <div className="adm-row-2">
                  <Field
                    label="Slug"
                    error={errors.slug}
                    hint={
                      isNew
                        ? `The address: /blog/${form.slug || "<slug>"}. Made from the title until you edit it.`
                        : `The address: /blog/${form.slug || "<slug>"}. Changing it breaks old links.`
                    }
                  >
                    {(p) => (
                      <span className="adm-input-row">
                        <input
                          {...p}
                          className="pf-input"
                          value={form.slug}
                          maxLength={BLOG_LIMITS.slug}
                          spellCheck={false}
                          autoCapitalize="none"
                          onChange={(e) => {
                            setSlugTouched(true);
                            set("slug", e.target.value.toLowerCase());
                          }}
                          required
                        />
                        <button
                          type="button"
                          className="eu-btn eu-btn--plain eu-btn--sm"
                          onClick={() => {
                            setSlugTouched(true);
                            set("slug", suggestBlogSlug(form.title));
                          }}
                        >
                          From title
                        </button>
                      </span>
                    )}
                  </Field>
                  <Field
                    label="Entry number"
                    error={errors.number}
                    hint={
                      /^\d+$/.test(form.number.trim())
                        ? `Shown as Entry ${form.number.trim().padStart(2, "0")}.`
                        : "Its place in the archive."
                    }
                  >
                    {(p) => (
                      <input
                        {...p}
                        className="pf-input adm-input--short"
                        inputMode="numeric"
                        value={form.number}
                        onChange={(e) => set("number", e.target.value)}
                        required
                      />
                    )}
                  </Field>
                </div>
                <Field
                  label="Eyebrow"
                  error={errors.eyebrow}
                  hint="The filing mark above the title, e.g. Faction File · Dwarf (optional)."
                  extra={<CharCount value={form.eyebrow} max={BLOG_LIMITS.eyebrow} />}
                >
                  {(p) => <input {...p} className="pf-input" value={form.eyebrow} onChange={(e) => set("eyebrow", e.target.value)} />}
                </Field>
                <fieldset className="adm-swatches">
                  <legend className="pf-label">Tone</legend>
                  <div className="adm-swatch-row">
                    {TONE_SWATCHES.map((t) => (
                      <label key={t.tone} className={`adm-swatch${form.tone === t.tone ? " is-active" : ""}`}>
                        <input
                          type="radio"
                          name="blog-tone"
                          className="adm-visually-hidden"
                          value={t.tone}
                          checked={form.tone === t.tone}
                          onChange={() => set("tone", t.tone)}
                        />
                        <span className="adm-swatch__dot" style={{ background: t.color }} aria-hidden="true" />
                        {t.label}
                      </label>
                    ))}
                  </div>
                  <span className="pf-hint">The entry's mark and the light behind its plate.</span>
                </fieldset>
                <Field
                  label="Summary"
                  error={errors.summary}
                  hint="The dek under the title, the archive line and the search description."
                  extra={<CharCount value={form.summary} max={BLOG_LIMITS.summary} />}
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
                <fieldset className="adm-fieldset--plain adm-blog-kind">
                  <legend className="pf-label">Kind</legend>
                  <div className="adm-radio-row" role="radiogroup" aria-label="Kind">
                    <label className="pf-check">
                      <input type="radio" name="blog-kind" checked={article} onChange={() => set("kind", "article")} />
                      <span>Article</span>
                    </label>
                    <label className="pf-check">
                      <input type="radio" name="blog-kind" checked={!article} onChange={() => set("kind", "restricted")} />
                      <span>Restricted archive (the corrupted Shaman file)</span>
                    </label>
                  </div>
                  {!article ? (
                    <p className="pf-hint" role="note">
                      A restricted entry shows the corrupted-archive page: no body and no featured cards are saved, only
                      its details and the call to action.
                    </p>
                  ) : null}
                </fieldset>
                <ImagePicker
                  label="Cover"
                  kind="blog"
                  assetId={form.coverAssetId}
                  onChange={(v) => set("coverAssetId", v)}
                  hint="Optional. Shown in the post's header (faction files keep their emblem) and on /blog when it leads. Public once the post is published."
                />
              </fieldset>

              {article ? (
                <fieldset className="pf-panel adm-fieldset" aria-describedby={errors.body ? `${titleId}-body-err` : undefined}>
                  <legend>Body</legend>
                  <FieldError id={`${titleId}-body-err`}>{errors.body}</FieldError>
                  {form.blocks.length === 0 ? <p className="pf-muted">No blocks yet. Add a paragraph to start.</p> : null}
                  <ol className="adm-blog-blocks">
                    {form.blocks.map((b, i) => (
                      <BlockEditor
                        key={b.key}
                        block={b}
                        index={i}
                        count={form.blocks.length}
                        error={blockErrors[b.key]}
                        onChange={(patch) => {
                          setBlocks((list) => updateBlock(list, i, patch));
                          if (blockErrors[b.key]) {
                            setErrors((e) => ({ ...e, blocks: { ...(e.blocks ?? {}), [b.key]: {} } }));
                          }
                        }}
                        onMove={(delta) => setBlocks((list) => moveBlock(list, i, delta))}
                        onRemove={() => removeBlockAt(i)}
                      />
                    ))}
                  </ol>
                  <div className="adm-blog-add" role="group" aria-label="Add a block">
                    {ADD_KINDS.map((k) => (
                      <button
                        key={k}
                        type="button"
                        className="eu-btn eu-btn--plain eu-btn--sm"
                        disabled={form.blocks.length >= BLOG_LIMITS.blocks}
                        onClick={() => setBlocks((list) => addBlock(list, k))}
                      >
                        + {BLOCK_LABEL[k]}
                      </button>
                    ))}
                  </div>
                </fieldset>
              ) : null}

              {article ? (
                <FeaturedEditor
                  featured={form.featured}
                  headings={headings}
                  errors={featuredErrors}
                  listError={errors.featuredList}
                  onChange={setFeatured}
                />
              ) : null}

              <fieldset className="pf-panel adm-fieldset">
                <legend>Call to action</legend>
                <p className="pf-hint">The slab after the text. Leave it empty for none.</p>
                <Field
                  label="Headline"
                  error={errors.ctaHeadline}
                  extra={<CharCount value={form.ctaHeadline} max={BLOG_LIMITS.ctaHeadline} />}
                >
                  {(p) => (
                    <input {...p} className="pf-input" value={form.ctaHeadline} onChange={(e) => set("ctaHeadline", e.target.value)} />
                  )}
                </Field>
                <Field
                  label="Text (optional)"
                  error={errors.ctaBody}
                  extra={<CharCount value={form.ctaBody} max={BLOG_LIMITS.ctaBody} />}
                >
                  {(p) => (
                    <textarea
                      {...p}
                      className="pf-textarea adm-textarea--short"
                      value={form.ctaBody}
                      onChange={(e) => set("ctaBody", e.target.value)}
                    />
                  )}
                </Field>
                <FieldError id={`${titleId}-links-err`}>{errors.ctaLinks}</FieldError>
                <ol className="adm-blog-links">
                  {form.ctaLinks.map((l, i) => (
                    <LinkEditor
                      key={l.key}
                      link={l}
                      index={i}
                      count={form.ctaLinks.length}
                      error={linkErrors[l.key]}
                      onChange={(patch) => setLinks((list) => list.map((x, j) => (j === i ? { ...x, ...patch } : x)))}
                      onMove={(delta) => setLinks((list) => moveBlock(list, i, delta))}
                      onRemove={() => setLinks((list) => removeBlock(list, i))}
                    />
                  ))}
                </ol>
                <p>
                  <button
                    type="button"
                    className="eu-btn eu-btn--plain eu-btn--sm"
                    disabled={form.ctaLinks.length >= BLOG_LIMITS.ctaLinks}
                    onClick={() => setLinks((list) => [...list, newLink()])}
                  >
                    + Link
                  </button>{" "}
                  <span className="pf-hint">Up to {BLOG_LIMITS.ctaLinks} links.</span>
                </p>
              </fieldset>
            </>
          )}
        </div>

        <aside className="adm-editor__side">
          <div className="pf-panel adm-publish">
            <h3 className="adm-h3">Publishing</h3>
            {row ? (
              <p className="adm-publish__state">
                <Badge tone={published ? "new" : "draft"}>{BLOG_STATUS_LABEL[rowStatus]}</Badge>
                {published && row.published_at ? `Since ${formatDateTime(row.published_at)}` : null}
              </p>
            ) : (
              <p className="pf-hint">A new post is a draft until you publish it.</p>
            )}
            <div className="pf-actions">
              <button type="submit" className="eu-btn eu-btn--blue eu-btn--sm" disabled={busy}>
                {published ? "Save changes" : "Save draft"}
              </button>
              <button
                type="button"
                className="eu-btn eu-btn--plain eu-btn--sm"
                aria-pressed={preview}
                onClick={() => setPreview((v) => !v)}
              >
                {preview ? "Back to editing" : "Preview"}
              </button>
            </div>
            {dirty ? <span className="pf-hint">Unsaved changes</span> : null}
            <div className="pf-actions">
              {published ? (
                <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" disabled={busy} onClick={() => void perform("unpublish")}>
                  Unpublish
                </button>
              ) : (
                <button type="button" className="eu-btn eu-btn--red eu-btn--sm" disabled={busy} onClick={() => void perform("publish")}>
                  Publish
                </button>
              )}
              {published && row ? (
                <a
                  className="eu-btn eu-btn--plain eu-btn--sm"
                  href={`/blog/${encodeURIComponent(row.slug)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  View on the blog ↗
                </a>
              ) : null}
            </div>
            {row && rowStatus === "draft" ? (
              <div className="adm-publish__secondary">
                {confirmDelete ? (
                  <div className="adm-confirm" role="group" aria-label="Confirm deletion">
                    <p>
                      Delete the draft “{row.title}”? This can't be undone.
                    </p>
                    <div className="pf-actions">
                      <button type="button" className="eu-btn eu-btn--red eu-btn--sm" disabled={busy} onClick={() => void remove()}>
                        Delete draft
                      </button>
                      <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" disabled={busy} onClick={() => setConfirmDelete(false)}>
                        Keep it
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="eu-btn eu-btn--ghost eu-btn--sm adm-danger"
                    disabled={busy}
                    onClick={() => setConfirmDelete(true)}
                  >
                    Delete draft…
                  </button>
                )}
              </div>
            ) : null}
            <LiveStatus status={status} />
          </div>
        </aside>
      </form>
    </div>
  );
}

// ── One body block ───────────────────────────────────────────────────────────

function ReorderTools({
  what,
  index,
  count,
  onMove,
  onRemove,
}: {
  what: string;
  index: number;
  count: number;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
}) {
  return (
    <span className="adm-blog-tools">
      <button type="button" className="pf-link-btn" aria-label={`Move ${what} up`} disabled={index === 0} onClick={() => onMove(-1)}>
        ↑ Up
      </button>
      <button
        type="button"
        className="pf-link-btn"
        aria-label={`Move ${what} down`}
        disabled={index === count - 1}
        onClick={() => onMove(1)}
      >
        ↓ Down
      </button>
      <button type="button" className="pf-link-btn adm-danger" aria-label={`Delete ${what}`} onClick={onRemove}>
        Delete
      </button>
    </span>
  );
}

function BlockEditor({
  block,
  index,
  count,
  error,
  onChange,
  onMove,
  onRemove,
}: {
  block: BlockDraft;
  index: number;
  count: number;
  error: BlockError | undefined;
  onChange: (patch: BlockPatch) => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
}) {
  const n = index + 1;
  const label = BLOCK_LABEL[block.kind];
  const what = `block ${n} (${label.toLowerCase()})`;
  const errId = useId();
  return (
    <li className={`adm-blog-block adm-blog-block--${block.kind}`} data-kind={block.kind}>
      <div className="adm-blog-block__head">
        <span className="adm-blog-block__kind">
          {n}. {label}
        </span>
        <ReorderTools what={what} index={index} count={count} onMove={onMove} onRemove={onRemove} />
      </div>
      {block.kind === "img" ? (
        <>
          <ImagePicker
            label={`Picture ${n}`}
            kind="blog"
            assetId={block.asset}
            onChange={(asset) => onChange({ asset })}
            hint="WebP, JPEG, PNG or AVIF, up to 15 MB. Public once the post is published."
          />
          <FieldError id={`${errId}-img`}>{error?.image}</FieldError>
          <Field
            label="Alt text"
            error={error?.alt}
            hint="What the picture shows, for readers who can't see it. Required."
            extra={<CharCount value={block.alt} max={BLOG_LIMITS.alt} />}
          >
            {(p) => <input {...p} className="pf-input" value={block.alt} onChange={(e) => onChange({ alt: e.target.value })} />}
          </Field>
          <Field label="Caption (optional)" error={error?.caption} extra={<CharCount value={block.caption} max={BLOG_LIMITS.caption} />}>
            {(p) => <input {...p} className="pf-input" value={block.caption} onChange={(e) => onChange({ caption: e.target.value })} />}
          </Field>
        </>
      ) : (
        <Field
          label={`${label} text`}
          error={error?.text}
          extra={<CharCount value={block.text} max={block.kind === "p" ? BLOG_LIMITS.paragraph : block.kind === "h2" ? BLOG_LIMITS.heading : BLOG_LIMITS.pull} />}
        >
          {(p) =>
            block.kind === "h2" ? (
              <input {...p} className="pf-input" value={block.text} onChange={(e) => onChange({ text: e.target.value })} />
            ) : (
              <textarea
                {...p}
                className={`pf-textarea${block.kind === "pull" ? " adm-textarea--short" : ""}`}
                value={block.text}
                onChange={(e) => onChange({ text: e.target.value })}
              />
            )
          }
        </Field>
      )}
    </li>
  );
}

// ── Featured cards ───────────────────────────────────────────────────────────

function FeaturedEditor({
  featured,
  headings,
  errors,
  listError,
  onChange,
}: {
  featured: FeaturedDraft[];
  headings: string[];
  errors: Record<string, { name?: string; anchor?: string }>;
  listError: string | undefined;
  onChange: (fn: (list: FeaturedDraft[]) => FeaturedDraft[]) => void;
}) {
  const listId = useId();
  const patch = (i: number, p: Partial<FeaturedDraft>) => onChange((list) => list.map((f, j) => (j === i ? { ...f, ...p } : f)));
  return (
    <fieldset className="pf-panel adm-fieldset">
      <legend>Featured cards</legend>
      <p className="pf-hint">
        Cards shown beside the text as “Known Figures”. Type a card's exact name (the list suggests them) and place it by
        the lead paragraph or after one of the post's headings.
      </p>
      <datalist id={listId}>
        {CARD_NAMES.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <FieldError id={`${listId}-err`}>{listError}</FieldError>
      {featured.length === 0 ? <p className="pf-muted">No featured cards.</p> : null}
      <ol className="adm-blog-cards">
        {featured.map((f, i) => {
          const card = CARD_BY_NAME.get(f.name.trim());
          const e = errors[f.key];
          const what = `card ${i + 1}${f.name ? ` (${f.name})` : ""}`;
          return (
            <li key={f.key} className="adm-blog-card">
              <div className="adm-blog-block__head">
                <span className="adm-blog-block__kind">Card {i + 1}</span>
                <ReorderTools
                  what={what}
                  index={i}
                  count={featured.length}
                  onMove={(delta) => onChange((list) => moveBlock(list, i, delta))}
                  onRemove={() => onChange((list) => removeBlock(list, i))}
                />
              </div>
              <div className="adm-row-2">
                <Field
                  label="Card name"
                  error={e?.name}
                  hint={card ? `${card.faction} · ${card.type}` : "Pick from the suggestions."}
                >
                  {(p) => (
                    <input
                      {...p}
                      className="pf-input"
                      list={listId}
                      value={f.name}
                      autoComplete="off"
                      onChange={(ev) => patch(i, { name: ev.target.value })}
                    />
                  )}
                </Field>
                <Field label="Placement" error={e?.anchor}>
                  {(p) => (
                    <select {...p} className="pf-select" value={f.anchor} onChange={(ev) => patch(i, { anchor: ev.target.value })}>
                      <option value="">By the lead paragraph</option>
                      {headings.map((h) => (
                        <option key={h} value={h}>
                          After “{h}”
                        </option>
                      ))}
                      {f.anchor !== "" && !headings.includes(f.anchor) ? (
                        <option value={f.anchor}>After “{f.anchor}” (no longer in the post)</option>
                      ) : null}
                    </select>
                  )}
                </Field>
              </div>
              <label className="pf-check">
                <input type="checkbox" checked={f.loreException} onChange={(ev) => patch(i, { loreException: ev.target.checked })} />
                <span>Lore exception: the card's faction differs from the page's on purpose</span>
              </label>
            </li>
          );
        })}
      </ol>
      <p>
        <button
          type="button"
          className="eu-btn eu-btn--plain eu-btn--sm"
          disabled={featured.length >= BLOG_LIMITS.featured}
          onClick={() => onChange((list) => [...list, newFeatured()])}
        >
          + Card
        </button>
      </p>
    </fieldset>
  );
}

// ── Call-to-action links ─────────────────────────────────────────────────────

function LinkEditor({
  link,
  index,
  count,
  error,
  onChange,
  onMove,
  onRemove,
}: {
  link: LinkDraft;
  index: number;
  count: number;
  error: { label?: string; path?: string } | undefined;
  onChange: (patch: Partial<LinkDraft>) => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
}) {
  const what = `link ${index + 1}${link.label ? ` (${link.label})` : ""}`;
  return (
    <li className="adm-blog-link">
      <div className="adm-blog-block__head">
        <span className="adm-blog-block__kind">Link {index + 1}</span>
        <ReorderTools what={what} index={index} count={count} onMove={onMove} onRemove={onRemove} />
      </div>
      <div className="adm-row-2">
        <Field label="Label" error={error?.label} extra={<CharCount value={link.label} max={BLOG_LIMITS.linkLabel} />}>
          {(p) => <input {...p} className="pf-input" value={link.label} onChange={(e) => onChange({ label: e.target.value })} />}
        </Field>
        <Field label="Goes to">
          {(p) => (
            <select
              {...p}
              className="pf-select"
              value={link.dest}
              onChange={(e) => onChange({ dest: e.target.value === "beta" ? "beta" : "path" })}
            >
              <option value="path">A page on this site</option>
              <option value="beta">The TCG beta</option>
            </select>
          )}
        </Field>
      </div>
      {link.dest === "path" ? (
        <Field label="Path" error={error?.path} hint="e.g. /cards, /cards?faction=Dwarf, /atlas or /blog">
          {(p) => (
            <input
              {...p}
              className="pf-input"
              value={link.path}
              spellCheck={false}
              autoCapitalize="none"
              onChange={(e) => onChange({ path: e.target.value })}
            />
          )}
        </Field>
      ) : null}
      <label className="pf-check">
        <input type="checkbox" checked={link.primary} onChange={(e) => onChange({ primary: e.target.checked })} />
        <span>Primary (the bright button)</span>
      </label>
    </li>
  );
}
