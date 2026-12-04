/** Small shared pieces for the admin pages (styles: admin.css). */
import "./admin.css";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ApiError, api } from "../api";
import { useAuth } from "../auth";
import { Badge } from "../ui";
import { charLen, chunk, STATE_LABEL, unlockErrorText, type AssetKind, type ChapterState } from "./adminLogic";
import { deleteAssetIfUnreferenced, errorText } from "./adminDb";
import { IMAGE_ACCEPT, uploadImage } from "./upload";

/** Adds <meta name="robots" content="noindex"> while mounted. */
export function useNoIndex(): void {
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex";
    meta.setAttribute("data-admin-noindex", "");
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);
}

/** Billing mode for metrics/subscriber queries, from the Worker's /api/me. */
export function useBillingMode(): { livemode: boolean; known: boolean; ready: boolean } {
  const { me, meLoading } = useAuth();
  return { livemode: me?.billing.livemode ?? false, known: me !== null, ready: me !== null || !meLoading };
}

/** Signed admin preview URLs for assets (batched ≤300 per request). */
export function useAssetUrls(ids: ReadonlyArray<string | null | undefined>): {
  urls: Record<string, string>;
  error: string | null;
} {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const requested = useRef(new Set<string>());
  const key = [...new Set(ids.filter((x): x is string => typeof x === "string" && x !== ""))].sort().join(",");

  useEffect(() => {
    const wanted = key === "" ? [] : key.split(",");
    const missing = wanted.filter((id) => !requested.current.has(id));
    if (missing.length === 0) return;
    for (const id of missing) requested.current.add(id);
    let alive = true;
    const finished = new Set<string>();
    void (async () => {
      for (const batch of chunk(missing, 300)) {
        try {
          const res = await api.adminMediaUrls(batch);
          if (!alive) return;
          for (const id of batch) finished.add(id);
          setUrls((prev) => ({ ...prev, ...res.urls }));
          setError(null);
        } catch (e) {
          for (const id of batch) requested.current.delete(id);
          if (alive) setError(errorText(e));
        }
      }
    })();
    return () => {
      alive = false;
      // Allow a re-request of anything this (cancelled) run didn't finish.
      for (const id of missing) if (!finished.has(id)) requested.current.delete(id);
    };
  }, [key]);

  return { urls, error };
}

export function Thumb({ url, alt, size = "md" }: { url: string | undefined; alt: string; size?: "sm" | "md" | "lg" }) {
  return (
    <span className={`adm-thumb adm-thumb--${size}`}>
      {url ? <img src={url} alt={alt} loading="lazy" decoding="async" /> : <span aria-hidden="true">—</span>}
    </span>
  );
}

export function FieldError({ id, children }: { id: string; children: ReactNode }) {
  if (!children) return null;
  return (
    <span id={id} className="adm-field-error">
      {children}
    </span>
  );
}

export function CharCount({ value, max }: { value: string; max: number }) {
  const n = charLen(value.trim());
  return (
    <span className={`pf-hint adm-count${n > max ? " adm-count--over" : ""}`} aria-live="polite">
      {n} / {max}
    </span>
  );
}

/** Polite live region for save/upload outcomes. */
export function LiveStatus({ status }: { status: { kind: "ok" | "error" | "busy"; text: string } | null }) {
  return (
    <span className={`adm-status${status ? ` adm-status--${status.kind}` : ""}`} role="status" aria-live="polite">
      {status?.text ?? ""}
    </span>
  );
}

export type StatusValue = { kind: "ok" | "error" | "busy"; text: string } | null;

/**
 * Image picker for a single cover/artwork: uploads immediately and reports the
 * new asset id; the caller saves it to its row.
 */
export function ImagePicker({
  label,
  kind,
  assetId,
  onChange,
  hint,
}: {
  label: string;
  kind: AssetKind;
  assetId: string | null;
  onChange: (id: string | null) => void;
  hint?: ReactNode;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<StatusValue>(null);
  const { urls, error } = useAssetUrls([assetId]);
  const url = assetId ? urls[assetId] : undefined;
  // Images uploaded here but never saved; dropped again if superseded.
  const unsaved = useRef(new Set<string>());

  const discardUnsaved = (id: string | null) => {
    if (id && unsaved.current.has(id)) {
      unsaved.current.delete(id);
      void deleteAssetIfUnreferenced(id);
    }
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setStatus({ kind: "busy", text: `Uploading ${file.name}…` });
    try {
      const asset = await uploadImage(file, kind);
      discardUnsaved(assetId);
      unsaved.current.add(asset.id);
      onChange(asset.id);
      setStatus({ kind: "ok", text: "Uploaded. Save to apply it." });
    } catch (e) {
      setStatus({ kind: "error", text: `Upload failed: ${errorText(e)}` });
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  return (
    <div className="pf-field">
      <span className="pf-label">{label}</span>
      <div className="adm-picker">
        <Thumb url={url} alt={assetId ? `${label} preview` : "No image"} size="lg" />
        <div className="adm-picker__controls">
          <label className={`eu-btn eu-btn--plain eu-btn--sm adm-file-btn${status?.kind === "busy" ? " is-disabled" : ""}`}>
            {assetId ? "Replace image" : "Upload image"}
            <input
              ref={fileRef}
              className="adm-visually-hidden"
              type="file"
              accept={IMAGE_ACCEPT}
              aria-label={`${assetId ? "Replace" : "Upload"} ${label.toLowerCase()} image`}
              disabled={status?.kind === "busy"}
              onChange={(e) => void onFile(e.target.files?.[0])}
            />
          </label>
          {assetId ? (
            <button
              type="button"
              className="pf-link-btn"
              onClick={() => {
                discardUnsaved(assetId);
                onChange(null);
                setStatus({ kind: "ok", text: "Image removed. Save to apply." });
              }}
            >
              Remove image
            </button>
          ) : null}
          {hint ? <span className="pf-hint">{hint}</span> : null}
          {assetId && !url && error ? <span className="pf-hint">Preview unavailable: {error}</span> : null}
          <LiveStatus status={status} />
        </div>
      </div>
    </div>
  );
}

export interface FieldControlProps {
  id: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}

/** Label + control + hint/error wiring (the control receives id/aria props). */
export function Field({
  label,
  hint,
  error,
  extra,
  children,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | undefined;
  extra?: ReactNode;
  children: (props: FieldControlProps) => ReactNode;
  className?: string;
}) {
  const id = useId();
  const described = [hint ? `${id}-hint` : "", error ? `${id}-err` : ""].filter(Boolean).join(" ");
  return (
    <div className={`pf-field${className ? ` ${className}` : ""}`}>
      <label className="pf-label" htmlFor={id}>
        {label}
      </label>
      {children({ id, "aria-describedby": described || undefined, "aria-invalid": error ? true : undefined })}
      {hint || extra ? (
        <span className="adm-field-foot">
          {hint ? (
            <span id={`${id}-hint`} className="pf-hint">
              {hint}
            </span>
          ) : (
            <span />
          )}
          {extra}
        </span>
      ) : null}
      <FieldError id={`${id}-err`}>{error}</FieldError>
    </div>
  );
}

/** Warns before closing the tab while `active` (unsaved edits, uploads). */
export function useBeforeUnload(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [active]);
}

/** Wraps a wide table so it scrolls inside itself, not the page. */
export function TableWrap({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="adm-table-wrap" role="region" aria-label={label} tabIndex={0}>
      {children}
    </div>
  );
}

export const DASH = "—";

export function StateBadge({ state }: { state: ChapterState }) {
  const tone =
    state === "draft" ? "draft" : state === "scheduled" ? "scheduled" : state === "published" ? "new" : "neutral";
  return <Badge tone={tone}>{STATE_LABEL[state]}</Badge>;
}

// ── The admin PIN and emailed codes ──────────────────────────────────────────

/** The admin's words for a refused unlock or PIN step. */
export const stepError = (e: unknown): string => (e instanceof ApiError ? unlockErrorText(e) : errorText(e));

/** A PIN or code field: digits only, masked for a PIN. */
export function DigitsField({
  label,
  name,
  value,
  onChange,
  secret = false,
  length,
  autoComplete = "off",
}: {
  label: string;
  /** A stable field name (admin-pin, admin-code, admin-new-pin…), for password managers and the browser suites. */
  name: string;
  value: string;
  onChange: (v: string) => void;
  secret?: boolean;
  length: number;
  autoComplete?: string;
}) {
  const id = useId();
  return (
    <label className="pf-field" htmlFor={id}>
      <span>{label}</span>
      <input
        id={id}
        name={name}
        className="pf-input adm-code"
        type={secret ? "password" : "text"}
        inputMode="numeric"
        autoComplete={autoComplete}
        // A code may be typed or pasted as "1234 5678".
        maxLength={secret ? length : length + 1}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required
      />
    </label>
  );
}
