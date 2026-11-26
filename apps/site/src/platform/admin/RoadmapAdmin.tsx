/**
 * Production roadmap items. Funding figures are ONLY what an admin types in;
 * nothing here computes or derives amounts.
 */
import { useCallback, useEffect, useState } from "react";
import type { RoadmapItem } from "../types";
import { Badge, formatDate, formatMoney, Loading, Notice } from "../ui";
import {
  centsToDollarsInput,
  ROADMAP_CATEGORY_LABEL,
  ROADMAP_STATUS_LABEL,
  validateRoadmapForm,
  type RoadmapForm,
} from "./adminLogic";
import { db, deleteAssetIfUnreferenced, errorText, run } from "./adminDb";
import { CharCount, DASH, Field, ImagePicker, LiveStatus, TableWrap, Thumb, useAssetUrls, type StatusValue } from "./kit";

const CATEGORIES = Object.entries(ROADMAP_CATEGORY_LABEL) as Array<[RoadmapForm["category"], string]>;
const STATUSES = Object.entries(ROADMAP_STATUS_LABEL) as Array<[RoadmapForm["status"], string]>;

const AMOUNT_NOTICE = "Amounts appear publicly exactly as entered. Only publish figures you can verify.";

function money(cents: number | null): string {
  return cents === null || cents === undefined ? DASH : formatMoney(Number(cents), "usd");
}

export function AdminRoadmap() {
  const [rows, setRows] = useState<RoadmapItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<RoadmapItem | "new" | null>(null);
  const [status, setStatus] = useState<StatusValue>(null);
  const { urls } = useAssetUrls((rows ?? []).map((r) => r.image_asset_id));

  const load = useCallback(async () => {
    try {
      setRows(
        await run<RoadmapItem[]>(
          db().from("roadmap_items").select("*").order("sort").order("created_at", { ascending: false }),
        ),
      );
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const remove = async (item: RoadmapItem) => {
    if (!window.confirm(`Delete the roadmap item "${item.title}"? This can't be undone.`)) return;
    setStatus({ kind: "busy", text: "Deleting…" });
    try {
      const gone = await run<Array<{ id: string }>>(db().from("roadmap_items").delete().eq("id", item.id).select("id"));
      if (!gone?.length) throw new Error("Nothing was deleted. Reload and try again.");
      void deleteAssetIfUnreferenced(item.image_asset_id);
      if (editing !== "new" && editing?.id === item.id) setEditing(null);
      setStatus({ kind: "ok", text: `"${item.title}" deleted.` });
      await load();
    } catch (e) {
      setStatus({ kind: "error", text: `Not deleted: ${errorText(e)}` });
    }
  };

  return (
    <section aria-labelledby="adm-roadmap-h">
      <div className="adm-toolbar">
        <h2 id="adm-roadmap-h" className="adm-h2">
          Roadmap
        </h2>
        <button type="button" className="eu-btn eu-btn--purple eu-btn--sm" onClick={() => setEditing("new")}>
          Add item
        </button>
      </div>
      <Notice kind="warn">{AMOUNT_NOTICE}</Notice>
      <p className="pf-hint">The public roadmap page is switched on or off under Settings.</p>
      {error ? <Notice kind="error">Couldn't load the roadmap: {error}</Notice> : null}
      {rows === null && !error ? <Loading /> : null}
      <LiveStatus status={status} />

      {editing ? (
        <RoadmapEditor
          key={editing === "new" ? "new" : editing.id}
          row={editing === "new" ? null : editing}
          onDone={async (msg) => {
            setEditing(null);
            if (msg) setStatus({ kind: "ok", text: msg });
            await load();
          }}
        />
      ) : null}

      {rows && rows.length === 0 ? <p className="pf-muted">No roadmap items yet.</p> : null}
      {rows && rows.length > 0 ? (
        <TableWrap label="Roadmap items">
          <table className="adm-table">
            <thead>
              <tr>
                <th scope="col">Image</th>
                <th scope="col">Item</th>
                <th scope="col">Status</th>
                <th scope="col" className="num">
                  Goal
                </th>
                <th scope="col" className="num">
                  Current
                </th>
                <th scope="col">Visibility</th>
                <th scope="col" className="num">
                  Sort
                </th>
                <th scope="col">
                  <span className="adm-visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Thumb url={r.image_asset_id ? urls[r.image_asset_id] : undefined} alt="" size="sm" />
                  </td>
                  <td>
                    {r.title}
                    <span className="adm-sub">{ROADMAP_CATEGORY_LABEL[r.category] ?? r.category}</span>
                  </td>
                  <td className="nowrap">{ROADMAP_STATUS_LABEL[r.status] ?? r.status}</td>
                  <td className="num">{money(r.goal_amount_cents)}</td>
                  <td className="num">{money(r.current_amount_cents)}</td>
                  <td>
                    {r.published ? <Badge tone="new">Published</Badge> : <Badge tone="draft">Hidden</Badge>}
                    {r.published && r.published_at ? <span className="adm-sub">since {formatDate(r.published_at)}</span> : null}
                  </td>
                  <td className="num">{r.sort}</td>
                  <td className="nowrap">
                    <button type="button" className="pf-link-btn" onClick={() => setEditing(r)} aria-label={`Edit ${r.title}`}>
                      Edit
                    </button>{" "}
                    ·{" "}
                    <button
                      type="button"
                      className="pf-link-btn adm-danger"
                      onClick={() => void remove(r)}
                      aria-label={`Delete ${r.title}`}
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

function toForm(row: RoadmapItem | null): RoadmapForm {
  if (!row) {
    return {
      category: "production_update",
      title: "",
      body: "",
      status: "planned",
      goal: "",
      current: "",
      amount_note: "",
      image_asset_id: null,
      sort: "0",
      published: false,
    };
  }
  return {
    category: row.category,
    title: row.title,
    body: row.body ?? "",
    status: row.status,
    goal: centsToDollarsInput(row.goal_amount_cents),
    current: centsToDollarsInput(row.current_amount_cents),
    amount_note: row.amount_note ?? "",
    image_asset_id: row.image_asset_id,
    sort: String(row.sort),
    published: row.published,
  };
}

function RoadmapEditor({
  row,
  onDone,
}: {
  row: RoadmapItem | null;
  onDone: (message: string | null) => Promise<void>;
}) {
  const [form, setForm] = useState<RoadmapForm>(() => toForm(row));
  const [errors, setErrors] = useState<Partial<Record<keyof RoadmapForm, string>>>({});
  const [status, setStatus] = useState<StatusValue>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof RoadmapForm>(k: K, v: RoadmapForm[K]) => setForm((f) => ({ ...f, [k]: v }));

  const save = async () => {
    const v = validateRoadmapForm(form);
    if (!v.ok) {
      setErrors(v.errors);
      setStatus({ kind: "error", text: "Fix the highlighted fields." });
      return;
    }
    const hasAmounts = v.payload.goal_amount_cents !== null || v.payload.current_amount_cents !== null;
    if (v.payload.published && hasAmounts && !row?.published) {
      if (!window.confirm(`${AMOUNT_NOTICE}\n\nPublish this item with the amounts you entered?`)) return;
    }
    setErrors({});
    setBusy(true);
    setStatus({ kind: "busy", text: "Saving…" });
    // published_at records the FIRST publication only.
    const publishedAt = v.payload.published && !row?.published_at ? new Date().toISOString() : undefined;
    const values = { ...v.payload, ...(publishedAt ? { published_at: publishedAt } : {}) };
    try {
      const c = db();
      if (row) {
        await run(c.from("roadmap_items").update(values).eq("id", row.id).select("id").single());
        if (row.image_asset_id && row.image_asset_id !== v.payload.image_asset_id) {
          void deleteAssetIfUnreferenced(row.image_asset_id);
        }
      } else {
        await run(c.from("roadmap_items").insert(values).select("id").single());
      }
      await onDone(`"${v.payload.title}" saved${v.payload.published ? " and published" : ""}.`);
    } catch (e) {
      setStatus({ kind: "error", text: `Not saved: ${errorText(e)}` });
      setBusy(false);
    }
  };

  const cancel = () => {
    if (form.image_asset_id && form.image_asset_id !== (row?.image_asset_id ?? null)) {
      void deleteAssetIfUnreferenced(form.image_asset_id);
    }
    void onDone(null);
  };

  return (
    <form
      className="pf-panel pf-form adm-inline-editor"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      aria-label={row ? `Edit ${row.title}` : "New roadmap item"}
    >
      <h3 className="adm-h4">{row ? "Edit roadmap item" : "New roadmap item"}</h3>
      <div className="adm-row-2">
        <Field label="Category">
          {(p) => (
            <select
              {...p}
              className="pf-select"
              value={form.category}
              onChange={(e) => set("category", e.target.value as RoadmapForm["category"])}
            >
              {CATEGORIES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Status">
          {(p) => (
            <select
              {...p}
              className="pf-select"
              value={form.status}
              onChange={(e) => set("status", e.target.value as RoadmapForm["status"])}
            >
              {STATUSES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <Field label="Title" error={errors.title} extra={<CharCount value={form.title} max={160} />}>
        {(p) => <input {...p} className="pf-input" value={form.title} onChange={(e) => set("title", e.target.value)} required />}
      </Field>
      <Field label="Details" error={errors.body} extra={<CharCount value={form.body} max={8000} />}>
        {(p) => <textarea {...p} className="pf-textarea" value={form.body} onChange={(e) => set("body", e.target.value)} />}
      </Field>

      <fieldset className="adm-fieldset adm-fieldset--plain">
        <legend>Funding figures (optional)</legend>
        <p className="pf-hint">{AMOUNT_NOTICE} Enter US dollars; leave empty to show no figure.</p>
        <div className="adm-row-2">
          <Field label="Goal ($)" error={errors.goal}>
            {(p) => (
              <input {...p} className="pf-input" inputMode="decimal" value={form.goal} onChange={(e) => set("goal", e.target.value)} />
            )}
          </Field>
          <Field label="Current ($)" error={errors.current}>
            {(p) => (
              <input
                {...p}
                className="pf-input"
                inputMode="decimal"
                value={form.current}
                onChange={(e) => set("current", e.target.value)}
              />
            )}
          </Field>
        </div>
        <Field
          label="Amount note"
          hint="e.g. where the figure comes from and when it was last updated."
          error={errors.amount_note}
          extra={<CharCount value={form.amount_note} max={300} />}
        >
          {(p) => (
            <input {...p} className="pf-input" value={form.amount_note} onChange={(e) => set("amount_note", e.target.value)} />
          )}
        </Field>
      </fieldset>

      <ImagePicker
        label="Image"
        kind="artwork"
        assetId={form.image_asset_id}
        onChange={(id) => set("image_asset_id", id)}
        hint="Optional artwork, up to 25 MB. Public once the item is published."
      />
      <Field label="Sort order" error={errors.sort} hint="Lower numbers come first.">
        {(p) => (
          <input
            {...p}
            className="pf-input adm-input--short"
            type="number"
            step={1}
            value={form.sort}
            onChange={(e) => set("sort", e.target.value)}
          />
        )}
      </Field>
      <label className="pf-check">
        <input type="checkbox" checked={form.published} onChange={(e) => set("published", e.target.checked)} />
        <span>Published (visible on the public roadmap)</span>
      </label>
      <div className="pf-actions">
        <button type="submit" className="eu-btn eu-btn--blue eu-btn--sm" disabled={busy}>
          Save item
        </button>
        <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" disabled={busy} onClick={cancel}>
          Cancel
        </button>
        <LiveStatus status={status} />
      </div>
    </form>
  );
}
