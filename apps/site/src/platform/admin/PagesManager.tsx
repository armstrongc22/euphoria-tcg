/**
 * Page list for one chapter: thumbnails, reorder (drag or keyboard buttons),
 * replace, delete, spread flag and alt text. Page rows are admin-only under
 * RLS (manga_chapter_pages_admin_all); positions change only through the
 * manga_append_pages / manga_reorder_pages / manga_delete_page RPCs.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent } from "react";
import type { ChapterRow } from "../types";
import { Loading, Notice } from "../ui";
import { charLen, formatBytes, moveItem } from "./adminLogic";
import { db, deleteAssetQuietly, errorText, rpc, run } from "./adminDb";
import { BulkUpload } from "./BulkUpload";
import { LiveStatus, Thumb, useAssetUrls, type StatusValue } from "./kit";
import { IMAGE_ACCEPT, readImageSize, uploadImage } from "./upload";

export interface PageRow {
  id: string;
  chapter_id: string;
  position: number;
  asset_id: string;
  is_spread: boolean;
  alt_text: string | null;
  media_assets: {
    width: number | null;
    height: number | null;
    original_filename: string | null;
    bytes: number;
    content_type: string;
  } | null;
}

const PAGE_SELECT =
  "id,chapter_id,position,asset_id,is_spread,alt_text,media_assets(width,height,original_filename,bytes,content_type)";

export function PagesManager({
  chapter,
  onCountChange,
}: {
  chapter: ChapterRow;
  onCountChange: (n: number) => void;
}) {
  const [pages, setPages] = useState<PageRow[] | null>(null);
  const [order, setOrder] = useState<PageRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<StatusValue>(null);
  const [busy, setBusy] = useState(false);
  const [rowStatus, setRowStatus] = useState<Record<string, StatusValue>>({});
  const [altDrafts, setAltDrafts] = useState<Record<string, string>>({});
  const [dragHandle, setDragHandle] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);
  const dragId = useRef<string | null>(null);
  const focusAfterMove = useRef<{ id: string; dir: "up" | "down" } | null>(null);
  const listRef = useRef<HTMLOListElement>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const rows = await run<PageRow[]>(
        db().from("manga_chapter_pages").select(PAGE_SELECT).eq("chapter_id", chapter.id).order("position"),
      );
      const list = rows ?? [];
      setPages(list);
      setOrder(list);
      setAltDrafts(Object.fromEntries(list.map((p) => [p.id, p.alt_text ?? ""])));
      onCountChange(list.length);
    } catch (e) {
      setError(errorText(e));
    }
  }, [chapter.id, onCountChange]);

  useEffect(() => {
    void load();
  }, [load]);

  const { urls, error: urlError } = useAssetUrls(order.map((p) => p.asset_id));

  const savedIds = (pages ?? []).map((p) => p.id).join(",");
  const orderDirty = order.map((p) => p.id).join(",") !== savedIds;

  // Keep keyboard focus on the moved page's button after a reorder.
  useLayoutEffect(() => {
    const f = focusAfterMove.current;
    if (!f || !listRef.current) return;
    focusAfterMove.current = null;
    const pick = (dir: string) =>
      listRef.current?.querySelector<HTMLButtonElement>(`button[data-move="${f.id}:${dir}"]`) ?? null;
    const btn = pick(f.dir);
    (btn && !btn.disabled ? btn : pick(f.dir === "up" ? "down" : "up"))?.focus();
  }, [order]);

  const move = (from: number, to: number, focus?: { id: string; dir: "up" | "down" }) => {
    if (to < 0 || to >= order.length) return;
    if (focus) focusAfterMove.current = focus;
    setOrder((o) => moveItem(o, from, to));
    setStatus({ kind: "ok", text: `Moved to position ${to + 1}. Save order to apply.` });
  };

  const saveOrder = async () => {
    setBusy(true);
    setStatus({ kind: "busy", text: "Saving order…" });
    try {
      await rpc("manga_reorder_pages", { p_chapter_id: chapter.id, p_page_ids: order.map((p) => p.id) });
      await load();
      setStatus({ kind: "ok", text: "Page order saved." });
    } catch (e) {
      setStatus({ kind: "error", text: `Order not saved: ${errorText(e)}` });
    } finally {
      setBusy(false);
    }
  };

  const setRow = (id: string, s: StatusValue) => setRowStatus((m) => ({ ...m, [id]: s }));

  const patchPage = async (page: PageRow, patch: Partial<Pick<PageRow, "is_spread" | "alt_text" | "asset_id">>) => {
    const updated = await run<PageRow>(
      db().from("manga_chapter_pages").update(patch).eq("id", page.id).select(PAGE_SELECT).single(),
    );
    const swap = (list: PageRow[]) => list.map((p) => (p.id === page.id ? { ...updated, position: p.position } : p));
    setPages((list) => (list ? swap(list) : list));
    setOrder(swap);
    return updated;
  };

  const toggleSpread = async (page: PageRow, value: boolean) => {
    setRow(page.id, { kind: "busy", text: "Saving…" });
    try {
      await patchPage(page, { is_spread: value });
      setRow(page.id, { kind: "ok", text: value ? "Marked as spread." : "Marked as single page." });
    } catch (e) {
      setRow(page.id, { kind: "error", text: errorText(e) });
    }
  };

  const saveAlt = async (page: PageRow) => {
    const draft = (altDrafts[page.id] ?? "").trim();
    if (draft === (page.alt_text ?? "")) return;
    if (charLen(draft) > 500) {
      setRow(page.id, { kind: "error", text: "Alt text can be at most 500 characters." });
      return;
    }
    setRow(page.id, { kind: "busy", text: "Saving alt text…" });
    try {
      await patchPage(page, { alt_text: draft === "" ? null : draft });
      setRow(page.id, { kind: "ok", text: "Alt text saved." });
    } catch (e) {
      setRow(page.id, { kind: "error", text: errorText(e) });
    }
  };

  const replace = async (page: PageRow, file: File | undefined) => {
    if (!file) return;
    setRow(page.id, { kind: "busy", text: `Uploading ${file.name}…` });
    try {
      const size = await readImageSize(file);
      const asset = await uploadImage(file, "page", size);
      const oldAsset = page.asset_id;
      try {
        await patchPage(page, { asset_id: asset.id });
      } catch (e) {
        // The page still shows the old image; drop the unused upload.
        await deleteAssetQuietly(asset.id);
        throw e;
      }
      const cleanup = await deleteAssetQuietly(oldAsset);
      setRow(
        page.id,
        cleanup
          ? { kind: "ok", text: `Image replaced. (The old file couldn't be removed: ${cleanup})` }
          : { kind: "ok", text: "Image replaced." },
      );
    } catch (e) {
      setRow(page.id, { kind: "error", text: `Not replaced: ${errorText(e)}` });
    }
  };

  const remove = async (page: PageRow, index: number) => {
    if (!window.confirm(`Delete page ${index + 1}? The image is removed permanently and later pages move up.`)) return;
    setBusy(true);
    setStatus({ kind: "busy", text: `Deleting page ${index + 1}…` });
    try {
      await rpc("manga_delete_page", { p_page_id: page.id });
      const cleanup = await deleteAssetQuietly(page.asset_id);
      await load();
      setStatus({
        kind: "ok",
        text: cleanup ? `Page deleted. (The image file couldn't be removed: ${cleanup})` : "Page deleted.",
      });
    } catch (e) {
      setStatus({ kind: "error", text: `Not deleted: ${errorText(e)}` });
    } finally {
      setBusy(false);
    }
  };

  // Drag and drop (pointer); the up/down buttons are the keyboard path.
  const onDragStart = (e: DragEvent<HTMLLIElement>, id: string) => {
    dragId.current = id;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", id);
  };
  const onDragOver = (e: DragEvent<HTMLLIElement>, id: string) => {
    if (!dragId.current) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOver !== id) setDragOver(id);
  };
  const onDrop = (e: DragEvent<HTMLLIElement>, targetIndex: number) => {
    e.preventDefault();
    const from = order.findIndex((p) => p.id === dragId.current);
    dragId.current = null;
    setDragOver(null);
    setDragHandle(null);
    if (from >= 0 && from !== targetIndex) move(from, targetIndex);
  };
  const onDragEnd = () => {
    dragId.current = null;
    setDragOver(null);
    setDragHandle(null);
  };

  return (
    <section className="adm-section" aria-labelledby="adm-pages-h">
      <div className="adm-toolbar">
        <h3 id="adm-pages-h" className="adm-h2">
          Pages {pages ? `(${pages.length})` : ""}
        </h3>
        <a
          className="eu-btn eu-btn--plain eu-btn--sm"
          href={`/manga/read/${encodeURIComponent(chapter.slug)}?preview=1`}
          target="_blank"
          rel="noopener noreferrer"
        >
          Preview as reader ↗
        </a>
      </div>

      {error ? (
        <Notice kind="error">
          Couldn't load pages: {error}{" "}
          <button type="button" className="pf-link-btn" onClick={() => void load()}>
            Retry
          </button>
        </Notice>
      ) : null}
      {pages === null && !error ? <Loading label="Loading pages…" /> : null}

      {pages !== null ? (
        <BulkUpload
          chapterId={chapter.id}
          disabled={orderDirty || busy}
          disabledReason={orderDirty ? "Save or discard the new page order before uploading." : undefined}
          onAppended={load}
        />
      ) : null}

      {urlError && order.length > 0 ? <p className="pf-hint">Thumbnails unavailable: {urlError}</p> : null}

      {orderDirty ? (
        <div className="adm-sticky-bar" role="region" aria-label="Unsaved page order">
          <span>Page order changed.</span>
          <button type="button" className="eu-btn eu-btn--blue eu-btn--sm" disabled={busy} onClick={() => void saveOrder()}>
            Save order
          </button>
          <button
            type="button"
            className="eu-btn eu-btn--plain eu-btn--sm"
            disabled={busy}
            onClick={() => {
              setOrder(pages ?? []);
              setStatus({ kind: "ok", text: "Order change discarded." });
            }}
          >
            Discard
          </button>
        </div>
      ) : null}
      <LiveStatus status={status} />

      {pages !== null && order.length === 0 ? <p className="pf-muted">No pages yet. Upload images above.</p> : null}

      {order.length > 0 ? (
        <ol className="adm-pages" ref={listRef}>
          {order.map((p, i) => {
            const meta = p.media_assets;
            const url = urls[p.asset_id];
            return (
              <li
                key={p.id}
                className={`adm-page${dragOver === p.id ? " is-over" : ""}${p.is_spread ? " is-spread" : ""}`}
                draggable={dragHandle === p.id}
                onDragStart={(e) => onDragStart(e, p.id)}
                onDragOver={(e) => onDragOver(e, p.id)}
                onDragLeave={() => setDragOver((v) => (v === p.id ? null : v))}
                onDrop={(e) => onDrop(e, i)}
                onDragEnd={onDragEnd}
              >
                <span
                  className="adm-page__handle"
                  title="Drag to reorder"
                  aria-hidden="true"
                  onPointerDown={() => setDragHandle(p.id)}
                  onPointerUp={() => setDragHandle(null)}
                >
                  ⠿
                </span>
                <span className="adm-page__pos">{i + 1}</span>
                {url ? (
                  <a href={url} target="_blank" rel="noopener noreferrer" className="adm-page__thumb">
                    <Thumb url={url} alt={`Page ${i + 1}`} />
                  </a>
                ) : (
                  <span className="adm-page__thumb">
                    <Thumb url={undefined} alt={`Page ${i + 1}`} />
                  </span>
                )}
                <div className="adm-page__info">
                  <span className="adm-page__name">{meta?.original_filename ?? "Untitled image"}</span>
                  <span className="pf-hint">
                    {meta?.width && meta.height ? `${meta.width}×${meta.height}` : "Size unknown"}
                    {meta ? ` · ${formatBytes(meta.bytes)}` : ""}
                    {p.position !== i + 1 ? ` · was ${p.position}` : ""}
                  </span>
                  <label className="pf-check">
                    <input
                      type="checkbox"
                      checked={p.is_spread}
                      disabled={orderDirty}
                      onChange={(e) => void toggleSpread(p, e.target.checked)}
                    />
                    <span>Two-page spread</span>
                  </label>
                  <label className="adm-alt">
                    <span className="pf-hint">Alt text</span>
                    <input
                      className="pf-input"
                      value={altDrafts[p.id] ?? ""}
                      maxLength={500}
                      disabled={orderDirty}
                      onChange={(e) => setAltDrafts((m) => ({ ...m, [p.id]: e.target.value }))}
                      onBlur={() => void saveAlt(p)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void saveAlt(p);
                        }
                      }}
                      aria-label={`Alt text for page ${i + 1}`}
                    />
                  </label>
                  <LiveStatus status={rowStatus[p.id] ?? null} />
                </div>
                <div className="adm-page__actions">
                  <button
                    type="button"
                    className="eu-btn eu-btn--plain eu-btn--sm"
                    data-move={`${p.id}:up`}
                    disabled={i === 0 || busy}
                    aria-label={`Move page ${i + 1} up`}
                    onClick={() => move(i, i - 1, { id: p.id, dir: "up" })}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="eu-btn eu-btn--plain eu-btn--sm"
                    data-move={`${p.id}:down`}
                    disabled={i === order.length - 1 || busy}
                    aria-label={`Move page ${i + 1} down`}
                    onClick={() => move(i, i + 1, { id: p.id, dir: "down" })}
                  >
                    ↓
                  </button>
                  <label
                    className={`eu-btn eu-btn--plain eu-btn--sm adm-file-btn${orderDirty || busy ? " is-disabled" : ""}`}
                  >
                    Replace
                    <input
                      className="adm-visually-hidden"
                      type="file"
                      accept={IMAGE_ACCEPT}
                      disabled={orderDirty || busy}
                      aria-label={`Replace image for page ${i + 1}`}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        void replace(p, f);
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    className="eu-btn eu-btn--ghost eu-btn--sm adm-danger"
                    disabled={orderDirty || busy}
                    aria-label={`Delete page ${i + 1}`}
                    onClick={() => void remove(p, i)}
                  >
                    Delete
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      ) : null}
    </section>
  );
}
