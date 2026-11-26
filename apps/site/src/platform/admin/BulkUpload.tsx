/**
 * Bulk page upload: pick or drop files → natural-sort by filename → review the
 * order (and spread flags) → upload 3 at a time → append all successfully
 * uploaded assets to the chapter in ONE manga_append_pages call.
 *
 * Uploaded asset ids are never thrown away silently: failed uploads can be
 * retried, and a failed append can be retried without re-uploading.
 */
import { useEffect, useRef, useState, type DragEvent } from "react";
import { api } from "../api";
import { Notice } from "../ui";
import { detectSpread, effectiveImageType, formatBytes, naturalCompare, runPool, validateImageFile } from "./adminLogic";
import { deleteAssetQuietly, errorText, rpc } from "./adminDb";
import { LiveStatus, useBeforeUnload, type StatusValue } from "./kit";
import { IMAGE_ACCEPT, readImageSize, withImageType } from "./upload";

interface Item {
  key: string;
  file: File;
  name: string;
  size: number;
  invalid: string | null;
  width: number | null;
  height: number | null;
  measuring: boolean;
  spread: boolean;
  state: "ready" | "uploading" | "done" | "failed";
  message: string | null;
  assetId: string | null;
}

type Phase = "idle" | "review" | "uploading" | "partial" | "appending" | "append_failed";

let keySeq = 0;

export function BulkUpload({
  chapterId,
  disabled,
  disabledReason,
  onAppended,
}: {
  chapterId: string;
  disabled: boolean;
  disabledReason?: string;
  onAppended: () => Promise<void> | void;
}) {
  const [items, setItems] = useState<Item[]>([]);
  const [phase, setPhase] = useState<Phase>("idle");
  const [status, setStatus] = useState<StatusValue>(null);
  const [appendError, setAppendError] = useState<string | null>(null);
  const [dropActive, setDropActive] = useState(false);
  // Mirrors uploaded ids synchronously for the auto-append after the pool ends.
  const uploaded = useRef(new Map<string, string>());

  const hasUploads = items.some((i) => i.assetId);
  useBeforeUnload(phase === "uploading" || phase === "appending" || hasUploads);

  const update = (key: string, patch: Partial<Item>) =>
    setItems((list) => list.map((i) => (i.key === key ? { ...i, ...patch } : i)));

  const addFiles = (files: File[]) => {
    if (files.length === 0 || disabled) return;
    if (phase !== "idle" && phase !== "review") return;
    const fresh: Item[] = files.map((file) => ({
      key: `f${++keySeq}`,
      file,
      name: file.name,
      size: file.size,
      invalid: validateImageFile(file, "page"),
      width: null,
      height: null,
      measuring: true,
      spread: false,
      state: "ready",
      message: null,
      assetId: null,
    }));
    setItems((list) => [...list, ...fresh].sort((a, b) => naturalCompare(a.name, b.name)));
    setPhase("review");
    setStatus({ kind: "ok", text: `${files.length} file${files.length === 1 ? "" : "s"} added. Check the order below.` });
    // Read dimensions (for spread detection and the asset row) a few at a time.
    void runPool(fresh, 4, async (item) => {
      const size = item.invalid ? null : await readImageSize(item.file);
      update(item.key, {
        measuring: false,
        width: size?.width ?? null,
        height: size?.height ?? null,
        spread: detectSpread(size?.width, size?.height),
      });
    });
  };

  const valid = items.filter((i) => !i.invalid);
  const failed = valid.filter((i) => i.state === "failed");
  const done = valid.filter((i) => i.assetId);
  const measuring = items.some((i) => i.measuring && !i.invalid);

  const reset = () => {
    setItems([]);
    setPhase("idle");
    setAppendError(null);
    uploaded.current = new Map();
  };

  const append = async (list: Item[]) => {
    const ordered = list.filter((i) => uploaded.current.get(i.key) ?? i.assetId);
    if (ordered.length === 0) return;
    setPhase("appending");
    setAppendError(null);
    setStatus({ kind: "busy", text: `Adding ${ordered.length} page${ordered.length === 1 ? "" : "s"} to the chapter…` });
    try {
      await rpc("manga_append_pages", {
        p_chapter_id: chapterId,
        p_asset_ids: ordered.map((i) => uploaded.current.get(i.key) ?? i.assetId),
        p_spreads: ordered.map((i) => i.spread),
      });
      reset();
      setStatus({ kind: "ok", text: `Added ${ordered.length} page${ordered.length === 1 ? "" : "s"}.` });
      await onAppended();
    } catch (e) {
      setPhase("append_failed");
      setAppendError(errorText(e));
      setStatus({ kind: "error", text: "The images uploaded, but adding them to the chapter failed." });
    }
  };

  const uploadAll = async (targets: Item[], all: Item[]) => {
    setPhase("uploading");
    setStatus({ kind: "busy", text: `Uploading ${targets.length} image${targets.length === 1 ? "" : "s"}…` });
    let failures = 0;
    await runPool(targets, 3, async (item) => {
      update(item.key, { state: "uploading", message: null });
      try {
        const { asset } = await api.uploadAsset(withImageType(item.file), {
          kind: "page",
          filename: item.name.slice(0, 255),
          width: item.width ?? undefined,
          height: item.height ?? undefined,
        });
        uploaded.current.set(item.key, asset.id);
        update(item.key, { state: "done", assetId: asset.id });
      } catch (e) {
        failures++;
        update(item.key, { state: "failed", message: errorText(e) });
      }
    });
    if (failures === 0) {
      await append(all);
    } else {
      setPhase("partial");
      setStatus({
        kind: "error",
        text: `${failures} upload${failures === 1 ? "" : "s"} failed. Retry them, or add the uploaded pages without them.`,
      });
    }
  };

  const start = () => {
    if (valid.length === 0 || measuring) return;
    const frozen = valid;
    void uploadAll(
      frozen.filter((i) => !i.assetId),
      frozen,
    );
  };

  const retryFailed = () => {
    const frozen = valid;
    void uploadAll(
      frozen.filter((i) => i.state === "failed"),
      frozen,
    );
  };

  const discard = async () => {
    const ids = valid.map((i) => uploaded.current.get(i.key) ?? i.assetId).filter((x): x is string => !!x);
    if (ids.length > 0) {
      if (!window.confirm(`Discard ${ids.length} uploaded image${ids.length === 1 ? "" : "s"}? They'll be deleted from storage.`)) {
        return;
      }
      setStatus({ kind: "busy", text: "Removing uploaded images…" });
      for (const id of ids) await deleteAssetQuietly(id);
    }
    reset();
    setStatus({ kind: "ok", text: "Upload cancelled." });
  };

  const removeItem = (key: string) => setItems((list) => list.filter((i) => i.key !== key));

  useEffect(() => {
    if (phase === "review" && items.length === 0) setPhase("idle");
  }, [phase, items.length]);

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDropActive(false);
    addFiles([...(e.dataTransfer.files ?? [])]);
  };

  const locked = phase === "uploading" || phase === "appending";
  const canPick = !disabled && (phase === "idle" || phase === "review");
  let position = 0;

  return (
    <div className="pf-panel adm-upload">
      <div
        className={`adm-drop${dropActive ? " is-active" : ""}${canPick ? "" : " is-disabled"}`}
        onDragOver={(e) => {
          if (!canPick || !e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          setDropActive(true);
        }}
        onDragLeave={() => setDropActive(false)}
        onDrop={(e) => (canPick ? onDrop(e) : e.preventDefault())}
      >
        <p className="adm-drop__title">Add pages</p>
        <p className="pf-hint">
          Drop images here or choose files. They're ordered by filename (page2 before page10), and you confirm the order
          before anything uploads. WebP, JPEG, PNG or AVIF, up to 25 MB each.
        </p>
        <label className={`eu-btn eu-btn--blue eu-btn--sm adm-file-btn${canPick ? "" : " is-disabled"}`}>
          Choose files…
          <input
            className="adm-visually-hidden"
            type="file"
            multiple
            accept={IMAGE_ACCEPT}
            aria-label="Choose page images to upload"
            disabled={!canPick}
            onChange={(e) => {
              addFiles([...(e.target.files ?? [])]);
              e.target.value = "";
            }}
          />
        </label>
        {disabled && disabledReason ? <p className="pf-hint">{disabledReason}</p> : null}
      </div>

      <LiveStatus status={status} />

      {items.length > 0 ? (
        <>
          <p className="pf-hint">
            {valid.length} page{valid.length === 1 ? "" : "s"} will be added after the current last page, in this order.
            {items.length > valid.length ? ` ${items.length - valid.length} file(s) will be skipped.` : ""}
            {measuring ? " Reading image sizes…" : ""}
          </p>
          <div className="adm-table-wrap" role="region" aria-label="Files to upload" tabIndex={0}>
            <table className="adm-table">
              <thead>
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">File</th>
                  <th scope="col">Size</th>
                  <th scope="col">Spread</th>
                  <th scope="col">Status</th>
                  <th scope="col">
                    <span className="adm-visually-hidden">Remove</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((i) => {
                  const pos = i.invalid ? null : ++position;
                  return (
                    <tr key={i.key} className={i.invalid ? "adm-row--muted" : undefined}>
                      <td className="num">{pos ?? "—"}</td>
                      <td className="adm-break">
                        {i.name}
                        <span className="adm-sub">
                          {formatBytes(i.size)} · {effectiveImageType(i.file) || "unknown type"}
                        </span>
                      </td>
                      <td className="nowrap">{i.width && i.height ? `${i.width}×${i.height}` : i.measuring ? "…" : "—"}</td>
                      <td>
                        {i.invalid ? (
                          "—"
                        ) : (
                          <input
                            type="checkbox"
                            checked={i.spread}
                            disabled={locked || i.assetId !== null}
                            aria-label={`Two-page spread: ${i.name}`}
                            onChange={(e) => update(i.key, { spread: e.target.checked })}
                          />
                        )}
                      </td>
                      <td>
                        {i.invalid ? (
                          <span className="adm-field-error">Skipped: {i.invalid}</span>
                        ) : i.state === "uploading" ? (
                          <span className="adm-progress" aria-label="Uploading">
                            Uploading…
                          </span>
                        ) : i.state === "done" ? (
                          <span className="adm-ok">Uploaded</span>
                        ) : i.state === "failed" ? (
                          <span className="adm-field-error">Failed: {i.message}</span>
                        ) : (
                          <span className="pf-hint">Ready</span>
                        )}
                      </td>
                      <td>
                        {phase === "review" ? (
                          <button
                            type="button"
                            className="pf-link-btn"
                            aria-label={`Remove ${i.name} from the upload`}
                            onClick={() => removeItem(i.key)}
                          >
                            Remove
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {phase === "uploading" || phase === "appending" ? (
            <div className="adm-progressbar" aria-hidden="true">
              <span style={{ width: `${valid.length ? Math.round((done.length / valid.length) * 100) : 0}%` }} />
            </div>
          ) : null}

          {appendError ? (
            <Notice kind="error">
              Adding pages failed: {appendError}. The {done.length} uploaded image{done.length === 1 ? " is" : "s are"}{" "}
              kept; retry when ready.
            </Notice>
          ) : null}

          <div className="pf-actions">
            {phase === "review" ? (
              <>
                <button
                  type="button"
                  className="eu-btn eu-btn--purple eu-btn--sm"
                  disabled={valid.length === 0 || measuring || disabled}
                  onClick={start}
                >
                  Upload {valid.length} page{valid.length === 1 ? "" : "s"}
                </button>
                <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" onClick={() => void discard()}>
                  Cancel
                </button>
              </>
            ) : null}
            {phase === "partial" ? (
              <>
                <button type="button" className="eu-btn eu-btn--purple eu-btn--sm" onClick={retryFailed}>
                  Retry {failed.length} failed upload{failed.length === 1 ? "" : "s"}
                </button>
                {done.length > 0 ? (
                  <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" onClick={() => void append(valid)}>
                    Add the {done.length} uploaded page{done.length === 1 ? "" : "s"} without them
                  </button>
                ) : null}
                <button type="button" className="eu-btn eu-btn--ghost eu-btn--sm adm-danger" onClick={() => void discard()}>
                  Discard all
                </button>
              </>
            ) : null}
            {phase === "append_failed" ? (
              <>
                <button type="button" className="eu-btn eu-btn--purple eu-btn--sm" onClick={() => void append(valid)}>
                  Retry adding pages
                </button>
                <button type="button" className="eu-btn eu-btn--ghost eu-btn--sm adm-danger" onClick={() => void discard()}>
                  Discard uploads
                </button>
              </>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
