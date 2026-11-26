/** Volumes and arcs of the euphoria series (public read, admin write under RLS). */
import { useCallback, useEffect, useState } from "react";
import type { ArcRow, VolumeRow } from "../types";
import { Loading, Notice } from "../ui";
import {
  slugify,
  validateArcForm,
  validateVolumeForm,
  type ArcForm,
  type VolumeForm,
} from "./adminLogic";
import { db, deleteAssetIfUnreferenced, errorText, loadSeries, run, type SeriesRow } from "./adminDb";
import { CharCount, DASH, Field, ImagePicker, LiveStatus, TableWrap, Thumb, useAssetUrls, type StatusValue } from "./kit";

export function AdminStructure() {
  const [series, setSeries] = useState<SeriesRow | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    loadSeries().then(setSeries, (e: unknown) => setError(errorText(e)));
  }, []);

  if (error) return <Notice kind="error">Couldn't load the series: {error}</Notice>;
  if (!series) return <Loading />;
  return (
    <div>
      <h2 className="adm-h2">Structure</h2>
      <p className="pf-hint">Volumes and arcs for {series.title}. Chapters are assigned to them in the chapter editor.</p>
      <Volumes seriesId={series.id} />
      <Arcs seriesId={series.id} />
    </div>
  );
}

// ── Volumes ──────────────────────────────────────────────────────────────────

const emptyVolume = (): VolumeForm => ({ number: "", title: "", synopsis: "", cover_asset_id: null, amazon_url: "" });

function Volumes({ seriesId }: { seriesId: string }) {
  const [rows, setRows] = useState<VolumeRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<VolumeRow | "new" | null>(null);
  const [status, setStatus] = useState<StatusValue>(null);
  const { urls } = useAssetUrls((rows ?? []).map((r) => r.cover_asset_id));

  const load = useCallback(async () => {
    try {
      setRows(await run<VolumeRow[]>(db().from("manga_volumes").select("*").eq("series_id", seriesId).order("number")));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, [seriesId]);

  useEffect(() => {
    void load();
  }, [load]);

  const remove = async (v: VolumeRow) => {
    if (!window.confirm(`Delete Volume ${v.number}? Its chapters stay, but are no longer assigned to a volume.`)) return;
    setStatus({ kind: "busy", text: "Deleting…" });
    try {
      const gone = await run<Array<{ id: string }>>(db().from("manga_volumes").delete().eq("id", v.id).select("id"));
      if (!gone?.length) throw new Error("Nothing was deleted. Reload and try again.");
      void deleteAssetIfUnreferenced(v.cover_asset_id);
      setStatus({ kind: "ok", text: `Volume ${v.number} deleted.` });
      if (editing !== "new" && editing?.id === v.id) setEditing(null);
      await load();
    } catch (e) {
      setStatus({ kind: "error", text: `Not deleted: ${errorText(e)}` });
    }
  };

  return (
    <section className="adm-section" aria-labelledby="adm-volumes-h">
      <div className="adm-toolbar">
        <h3 id="adm-volumes-h" className="adm-h3">
          Volumes
        </h3>
        <button type="button" className="eu-btn eu-btn--purple eu-btn--sm" onClick={() => setEditing("new")}>
          Add volume
        </button>
      </div>
      {error ? <Notice kind="error">Couldn't load volumes: {error}</Notice> : null}
      {rows === null && !error ? <Loading /> : null}
      <LiveStatus status={status} />
      {editing ? (
        <VolumeEditor
          key={editing === "new" ? "new" : editing.id}
          seriesId={seriesId}
          row={editing === "new" ? null : editing}
          onDone={async (msg) => {
            setEditing(null);
            if (msg) setStatus({ kind: "ok", text: msg });
            await load();
          }}
        />
      ) : null}
      {rows && rows.length === 0 ? <p className="pf-muted">No volumes yet.</p> : null}
      {rows && rows.length > 0 ? (
        <TableWrap label="Volumes">
          <table className="adm-table">
            <thead>
              <tr>
                <th scope="col">Cover</th>
                <th scope="col">No.</th>
                <th scope="col">Title</th>
                <th scope="col">Amazon</th>
                <th scope="col">
                  <span className="adm-visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((v) => (
                <tr key={v.id}>
                  <td>
                    <Thumb url={v.cover_asset_id ? urls[v.cover_asset_id] : undefined} alt={`Volume ${v.number} cover`} size="sm" />
                  </td>
                  <td className="num">{v.number}</td>
                  <td>
                    {v.title ?? DASH}
                    {v.synopsis ? <span className="adm-sub adm-clamp">{v.synopsis}</span> : null}
                  </td>
                  <td className="adm-break">
                    {v.amazon_url ? (
                      <a href={v.amazon_url} target="_blank" rel="noopener noreferrer">
                        Link ↗
                      </a>
                    ) : (
                      DASH
                    )}
                  </td>
                  <td className="nowrap">
                    <button type="button" className="pf-link-btn" onClick={() => setEditing(v)} aria-label={`Edit volume ${v.number}`}>
                      Edit
                    </button>{" "}
                    ·{" "}
                    <button
                      type="button"
                      className="pf-link-btn adm-danger"
                      onClick={() => void remove(v)}
                      aria-label={`Delete volume ${v.number}`}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      ) : null}
    </section>
  );
}

function VolumeEditor({
  seriesId,
  row,
  onDone,
}: {
  seriesId: string;
  row: VolumeRow | null;
  onDone: (message: string | null) => Promise<void>;
}) {
  const [form, setForm] = useState<VolumeForm>(() =>
    row
      ? {
          number: String(row.number),
          title: row.title ?? "",
          synopsis: row.synopsis ?? "",
          cover_asset_id: row.cover_asset_id,
          amazon_url: row.amazon_url ?? "",
        }
      : emptyVolume(),
  );
  const [errors, setErrors] = useState<Partial<Record<keyof VolumeForm, string>>>({});
  const [status, setStatus] = useState<StatusValue>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof VolumeForm>(k: K, v: VolumeForm[K]) => setForm((f) => ({ ...f, [k]: v }));

  const save = async () => {
    const v = validateVolumeForm(form);
    if (!v.ok) {
      setErrors(v.errors);
      setStatus({ kind: "error", text: "Fix the highlighted fields." });
      return;
    }
    setErrors({});
    setBusy(true);
    setStatus({ kind: "busy", text: "Saving…" });
    try {
      const c = db();
      if (row) {
        await run(c.from("manga_volumes").update(v.payload).eq("id", row.id).select("id").single());
        if (row.cover_asset_id && row.cover_asset_id !== v.payload.cover_asset_id) {
          void deleteAssetIfUnreferenced(row.cover_asset_id);
        }
      } else {
        await run(c.from("manga_volumes").insert({ ...v.payload, series_id: seriesId }).select("id").single());
      }
      await onDone(`Volume ${v.payload.number} saved.`);
    } catch (e) {
      setStatus({ kind: "error", text: `Not saved: ${errorText(e)}` });
      setBusy(false);
    }
  };

  return (
    <form
      className="pf-panel pf-form adm-inline-editor"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      aria-label={row ? `Edit volume ${row.number}` : "New volume"}
    >
      <h4 className="adm-h4">{row ? `Edit Volume ${row.number}` : "New volume"}</h4>
      <div className="adm-row-2">
        <Field label="Number" error={errors.number}>
          {(p) => (
            <input
              {...p}
              className="pf-input"
              type="number"
              min={1}
              step={1}
              value={form.number}
              onChange={(e) => set("number", e.target.value)}
              required
            />
          )}
        </Field>
        <Field label="Title" error={errors.title} hint="Optional" extra={<CharCount value={form.title} max={160} />}>
          {(p) => <input {...p} className="pf-input" value={form.title} onChange={(e) => set("title", e.target.value)} />}
        </Field>
      </div>
      <Field label="Synopsis" error={errors.synopsis} extra={<CharCount value={form.synopsis} max={4000} />}>
        {(p) => (
          <textarea {...p} className="pf-textarea" value={form.synopsis} onChange={(e) => set("synopsis", e.target.value)} />
        )}
      </Field>
      <ImagePicker
        label="Cover"
        kind="cover"
        assetId={form.cover_asset_id}
        onChange={(id) => set("cover_asset_id", id)}
        hint="Volume covers are public. Up to 15 MB."
      />
      <Field label="Amazon link" error={errors.amazon_url} hint="Optional. https:// only.">
        {(p) => (
          <input
            {...p}
            className="pf-input"
            type="url"
            value={form.amazon_url}
            maxLength={500}
            onChange={(e) => set("amazon_url", e.target.value)}
          />
        )}
      </Field>
      <div className="pf-actions">
        <button type="submit" className="eu-btn eu-btn--blue eu-btn--sm" disabled={busy}>
          Save volume
        </button>
        <button
          type="button"
          className="eu-btn eu-btn--plain eu-btn--sm"
          disabled={busy}
          onClick={() => {
            // Drop a cover uploaded in this form but never saved.
            if (form.cover_asset_id && form.cover_asset_id !== (row?.cover_asset_id ?? null)) {
              void deleteAssetIfUnreferenced(form.cover_asset_id);
            }
            void onDone(null);
          }}
        >
          Cancel
        </button>
        <LiveStatus status={status} />
      </div>
    </form>
  );
}

// ── Arcs ─────────────────────────────────────────────────────────────────────

function Arcs({ seriesId }: { seriesId: string }) {
  const [rows, setRows] = useState<ArcRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<ArcRow | "new" | null>(null);
  const [status, setStatus] = useState<StatusValue>(null);

  const load = useCallback(async () => {
    try {
      setRows(
        await run<ArcRow[]>(db().from("manga_arcs").select("*").eq("series_id", seriesId).order("sort").order("title")),
      );
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, [seriesId]);

  useEffect(() => {
    void load();
  }, [load]);

  const remove = async (a: ArcRow) => {
    if (!window.confirm(`Delete the arc "${a.title}"? Its chapters stay, but are no longer assigned to an arc.`)) return;
    setStatus({ kind: "busy", text: "Deleting…" });
    try {
      const gone = await run<Array<{ id: string }>>(db().from("manga_arcs").delete().eq("id", a.id).select("id"));
      if (!gone?.length) throw new Error("Nothing was deleted. Reload and try again.");
      setStatus({ kind: "ok", text: `Arc "${a.title}" deleted.` });
      if (editing !== "new" && editing?.id === a.id) setEditing(null);
      await load();
    } catch (e) {
      setStatus({ kind: "error", text: `Not deleted: ${errorText(e)}` });
    }
  };

  return (
    <section className="adm-section" aria-labelledby="adm-arcs-h">
      <div className="adm-toolbar">
        <h3 id="adm-arcs-h" className="adm-h3">
          Arcs
        </h3>
        <button type="button" className="eu-btn eu-btn--purple eu-btn--sm" onClick={() => setEditing("new")}>
          Add arc
        </button>
      </div>
      {error ? <Notice kind="error">Couldn't load arcs: {error}</Notice> : null}
      {rows === null && !error ? <Loading /> : null}
      <LiveStatus status={status} />
      {editing ? (
        <ArcEditor
          key={editing === "new" ? "new" : editing.id}
          seriesId={seriesId}
          row={editing === "new" ? null : editing}
          onDone={async (msg) => {
            setEditing(null);
            if (msg) setStatus({ kind: "ok", text: msg });
            await load();
          }}
        />
      ) : null}
      {rows && rows.length === 0 ? <p className="pf-muted">No arcs yet.</p> : null}
      {rows && rows.length > 0 ? (
        <TableWrap label="Arcs">
          <table className="adm-table">
            <thead>
              <tr>
                <th scope="col" className="num">
                  Sort
                </th>
                <th scope="col">Title</th>
                <th scope="col">Slug</th>
                <th scope="col">
                  <span className="adm-visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id}>
                  <td className="num">{a.sort}</td>
                  <td>
                    {a.title}
                    {a.description ? <span className="adm-sub adm-clamp">{a.description}</span> : null}
                  </td>
                  <td className="adm-break">{a.slug}</td>
                  <td className="nowrap">
                    <button type="button" className="pf-link-btn" onClick={() => setEditing(a)} aria-label={`Edit arc ${a.title}`}>
                      Edit
                    </button>{" "}
                    ·{" "}
                    <button
                      type="button"
                      className="pf-link-btn adm-danger"
                      onClick={() => void remove(a)}
                      aria-label={`Delete arc ${a.title}`}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      ) : null}
    </section>
  );
}

function ArcEditor({
  seriesId,
  row,
  onDone,
}: {
  seriesId: string;
  row: ArcRow | null;
  onDone: (message: string | null) => Promise<void>;
}) {
  const [form, setForm] = useState<ArcForm>(() =>
    row
      ? { slug: row.slug, title: row.title, description: row.description ?? "", sort: String(row.sort) }
      : { slug: "", title: "", description: "", sort: "0" },
  );
  const [slugTouched, setSlugTouched] = useState(row !== null);
  const [errors, setErrors] = useState<Partial<Record<keyof ArcForm, string>>>({});
  const [status, setStatus] = useState<StatusValue>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const v = validateArcForm(form);
    if (!v.ok) {
      setErrors(v.errors);
      setStatus({ kind: "error", text: "Fix the highlighted fields." });
      return;
    }
    setErrors({});
    setBusy(true);
    setStatus({ kind: "busy", text: "Saving…" });
    try {
      const c = db();
      if (row) await run(c.from("manga_arcs").update(v.payload).eq("id", row.id).select("id").single());
      else await run(c.from("manga_arcs").insert({ ...v.payload, series_id: seriesId }).select("id").single());
      await onDone(`Arc "${v.payload.title}" saved.`);
    } catch (e) {
      setStatus({ kind: "error", text: `Not saved: ${errorText(e)}` });
      setBusy(false);
    }
  };

  return (
    <form
      className="pf-panel pf-form adm-inline-editor"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      aria-label={row ? `Edit arc ${row.title}` : "New arc"}
    >
      <h4 className="adm-h4">{row ? `Edit arc` : "New arc"}</h4>
      <div className="adm-row-2">
        <Field label="Title" error={errors.title} extra={<CharCount value={form.title} max={160} />}>
          {(p) => (
            <input
              {...p}
              className="pf-input"
              value={form.title}
              onChange={(e) => {
                const title = e.target.value;
                setForm((f) => ({ ...f, title, slug: slugTouched ? f.slug : slugify(title, 80) }));
              }}
              required
            />
          )}
        </Field>
        <Field label="Slug" error={errors.slug} hint="Lowercase, hyphens.">
          {(p) => (
            <input
              {...p}
              className="pf-input"
              value={form.slug}
              maxLength={80}
              spellCheck={false}
              autoCapitalize="none"
              onChange={(e) => {
                setSlugTouched(true);
                setForm((f) => ({ ...f, slug: e.target.value.toLowerCase() }));
              }}
              required
            />
          )}
        </Field>
      </div>
      <Field label="Description" error={errors.description} extra={<CharCount value={form.description} max={4000} />}>
        {(p) => (
          <textarea
            {...p}
            className="pf-textarea"
            value={form.description}
            onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
          />
        )}
      </Field>
      <Field label="Sort order" error={errors.sort} hint="Lower numbers come first.">
        {(p) => (
          <input
            {...p}
            className="pf-input adm-input--short"
            type="number"
            step={1}
            value={form.sort}
            onChange={(e) => setForm((f) => ({ ...f, sort: e.target.value }))}
          />
        )}
      </Field>
      <div className="pf-actions">
        <button type="submit" className="eu-btn eu-btn--blue eu-btn--sm" disabled={busy}>
          Save arc
        </button>
        <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" disabled={busy} onClick={() => void onDone(null)}>
          Cancel
        </button>
        <LiveStatus status={status} />
      </div>
    </form>
  );
}
