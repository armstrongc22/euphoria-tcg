/**
 * site_settings editor. Each key saves on its own (update { value } per key)
 * and reports its own result. Values keep the seed's JSON shapes.
 */
import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { api, type BillingCheck } from "../api";
import { loadPublicSettings } from "../settings";
import { formatDateTime, Loading, Notice } from "../ui";
import { PIN_LENGTH, charLen, cleanPin, isHttpsUrl, isValidEmail, moveItem, parseCountryCodes, weakPin } from "./adminLogic";
import { db, errorText, run } from "./adminDb";
import { CharCount, DigitsField, LiveStatus, stepError, type StatusValue } from "./kit";

interface SettingRow {
  key: string;
  value: unknown;
  description: string | null;
  is_public: boolean;
  updated_at: string;
}

const SELECT = "key,value,description,is_public,updated_at";

const KNOWN = [
  "premium_enabled",
  "mission_message",
  "premium_name",
  "premium_price_label",
  "premium_price_label_yearly",
  "premium_yearly_savings_label",
  "premium_benefits",
  "premium_countries",
  "kickstarter",
  "amazon",
  "support_email",
  "roadmap_enabled",
] as const;
type KnownKey = (typeof KNOWN)[number];

const TITLES: Record<KnownKey, string> = {
  premium_enabled: "Subscription checkout",
  mission_message: "Mission message",
  premium_name: "Subscription name",
  premium_price_label: "Monthly price label",
  premium_price_label_yearly: "Annual price label",
  premium_yearly_savings_label: "Annual savings note",
  premium_benefits: "Subscription benefits",
  premium_countries: "Where Premium is sold",
  kickstarter: "Kickstarter",
  amazon: "Amazon",
  support_email: "Support email",
  roadmap_enabled: "Public roadmap",
};

export function AdminSettings() {
  const [rows, setRows] = useState<SettingRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRows(await run<SettingRow[]>(db().from("site_settings").select(SELECT).order("key")));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const onSaved = useCallback((row: SettingRow) => {
    setRows((list) => {
      const others = (list ?? []).filter((r) => r.key !== row.key);
      return [...others, row].sort((a, b) => a.key.localeCompare(b.key));
    });
    // Refresh the public settings cache so the site reflects the change.
    void loadPublicSettings(true);
  }, []);

  if (error) return <Notice kind="error">Couldn't load settings: {error}</Notice>;
  if (!rows) return <Loading label="Loading settings…" />;

  const byKey = new Map(rows.map((r) => [r.key, r]));
  const unknown = rows.filter((r) => !(KNOWN as readonly string[]).includes(r.key));
  const common = (key: KnownKey) => ({ settingKey: key, row: byKey.get(key) ?? null, onSaved });

  return (
    <div className="adm-settings">
      <h2 className="adm-h2">Settings</h2>
      <p className="pf-hint">Each setting saves on its own. Public settings appear on the site within a page load.</p>

      <PremiumToggle {...common("premium_enabled")} />
      <TextSetting
        {...common("mission_message")}
        multiline
        max={1000}
        hint="The artist-funding message shown publicly across the manga and subscription pages, exactly as written here."
      />
      <TextSetting {...common("premium_name")} max={80} />
      <TextSetting
        {...common("premium_price_label")}
        max={60}
        hint="Display text only. The amount actually charged is the Stripe Price configured on the server; keep this label in sync with it."
      />
      <TextSetting
        {...common("premium_price_label_yearly")}
        max={60}
        hint="Display text only, for the annual plan (the server's yearly Stripe Price). Keep it in sync with that price, and leave it empty while annual isn't on sale: it also switches the Subscription Terms to mention yearly billing."
      />
      <TextSetting
        {...common("premium_yearly_savings_label")}
        max={60}
        hint="Shown beside the annual plan and in the FAQ. Keep it true: $49.99 a year against 12 × $4.99 = $59.88 saves $9.89, about two months. Empty hides it."
      />
      <StripePrices />
      <CountriesSetting {...common("premium_countries")} />
      <BenefitsSetting {...common("premium_benefits")} />
      <KickstarterSetting {...common("kickstarter")} />
      <AmazonSetting {...common("amazon")} />
      <SupportEmailSetting {...common("support_email")} />
      <BoolSetting {...common("roadmap_enabled")} label="Show the public production roadmap page" />
      <AdminPinSetting />

      {unknown.length > 0 ? (
        <section className="adm-section">
          <h3 className="adm-h3">Other settings</h3>
          <p className="pf-hint">These keys have no editor here; change them in the SQL editor if needed.</p>
          {unknown.map((r) => (
            <div key={r.key} className="pf-panel adm-setting">
              <h4 className="adm-h4">
                <code>{r.key}</code>
              </h4>
              {r.description ? <p className="pf-hint">{r.description}</p> : null}
              <pre className="adm-json">{JSON.stringify(r.value, null, 2)}</pre>
            </div>
          ))}
        </section>
      ) : null}
    </div>
  );
}

// ── Shared plumbing ──────────────────────────────────────────────────────────

interface SettingProps {
  settingKey: KnownKey;
  row: SettingRow | null;
  onSaved: (row: SettingRow) => void;
}

function useSaver({ settingKey, row, onSaved }: SettingProps, isPublic = true) {
  const [status, setStatus] = useState<StatusValue>(null);
  const [busy, setBusy] = useState(false);
  const save = async (value: unknown, okText = "Saved."): Promise<boolean> => {
    setBusy(true);
    setStatus({ kind: "busy", text: "Saving…" });
    try {
      const c = db();
      const saved = await run<SettingRow>(
        row
          ? c.from("site_settings").update({ value }).eq("key", settingKey).select(SELECT).single()
          : c.from("site_settings").insert({ key: settingKey, value, is_public: isPublic }).select(SELECT).single(),
      );
      onSaved(saved);
      setStatus({ kind: "ok", text: okText });
      return true;
    } catch (e) {
      setStatus({ kind: "error", text: `Not saved: ${errorText(e)}` });
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { status, setStatus, busy, save };
}

function SettingCard({
  settingKey,
  row,
  children,
}: {
  settingKey: KnownKey;
  row: SettingRow | null;
  children: ReactNode;
}) {
  return (
    <section className="pf-panel adm-setting" aria-labelledby={`set-${settingKey}`}>
      <div className="adm-setting__head">
        <h3 id={`set-${settingKey}`} className="adm-h3">
          {TITLES[settingKey]}
        </h3>
        <code className="adm-setting__key">{settingKey}</code>
      </div>
      {row?.description ? <p className="pf-hint">{row.description}</p> : null}
      {!row ? <p className="pf-hint">This setting doesn't exist yet; saving creates it.</p> : null}
      {children}
      {row ? <p className="pf-hint adm-setting__meta">Last updated {formatDateTime(row.updated_at)}</p> : null}
    </section>
  );
}

/** Changes the admin PIN (step 2 of unlocking). Locks the admin's other unlocked browsers. */
function AdminPinSetting() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [status, setStatus] = useState<StatusValue>(null);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const c = cleanPin(current);
    const n = cleanPin(next);
    if (!c || !n) return setStatus({ kind: "error", text: `PINs are ${PIN_LENGTH} digits.` });
    if (c === n) return setStatus({ kind: "error", text: "Choose a PIN different from the current one." });
    if (weakPin(n)) return setStatus({ kind: "error", text: "That PIN is too easy to guess. Avoid one repeated digit and runs like 1234567." });
    if (again !== next) return setStatus({ kind: "error", text: "The two new PINs don't match." });
    setStatus({ kind: "busy", text: "Saving…" });
    try {
      await api.adminChangePin(c, n);
      setCurrent("");
      setNext("");
      setAgain("");
      setStatus({ kind: "ok", text: "PIN changed. Any other unlocked browser was locked." });
    } catch (err) {
      setStatus({ kind: "error", text: stepError(err) });
    }
  };

  return (
    <section className="pf-panel adm-setting" aria-labelledby="set-admin-pin">
      <div className="adm-setting__head">
        <h3 id="set-admin-pin" className="adm-h3">
          Admin PIN
        </h3>
      </div>
      <p className="pf-hint">
        Step 2 of unlocking this dashboard, after your password and before the emailed code. Changing it locks every
        other unlocked browser, and the admin mailbox is told.
      </p>
      <form className="pf-form" onSubmit={(e) => void save(e)} noValidate>
        <DigitsField label="Current PIN" name="admin-current-pin" value={current} onChange={setCurrent} length={PIN_LENGTH} secret />
        <DigitsField
          label={`New PIN (${PIN_LENGTH} digits)`}
          name="admin-new-pin"
          value={next}
          onChange={setNext}
          length={PIN_LENGTH}
          secret
        />
        <DigitsField label="Repeat the new PIN" name="admin-new-pin-again" value={again} onChange={setAgain} length={PIN_LENGTH} secret />
        <div className="pf-actions">
          <button type="submit" className="eu-btn eu-btn--purple eu-btn--sm" disabled={status?.kind === "busy"}>
            Change PIN
          </button>
          <LiveStatus status={status} />
        </div>
      </form>
    </section>
  );
}

const asString = (v: unknown): string => (typeof v === "string" ? v : "");
const asObject = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

// ── Editors ──────────────────────────────────────────────────────────────────

function PremiumToggle(props: SettingProps) {
  const current = props.row?.value === true;
  const { status, busy, save } = useSaver(props);
  const [confirming, setConfirming] = useState<boolean | null>(null);

  return (
    <SettingCard settingKey={props.settingKey} row={props.row}>
      <p>
        Checkout is currently <strong>{current ? "ON" : "OFF"}</strong>.
      </p>
      {confirming === null ? (
        <button
          type="button"
          className={`eu-btn eu-btn--sm ${current ? "eu-btn--plain" : "eu-btn--purple"}`}
          disabled={busy}
          onClick={() => setConfirming(!current)}
        >
          {current ? "Turn checkout off…" : "Turn checkout on…"}
        </button>
      ) : (
        <div className="adm-confirm" role="group" aria-label="Confirm checkout change">
          {confirming ? (
            <>
              <p>
                <strong>Turning this on makes subscriptions purchasable.</strong> Readers will see the subscribe button
                and can start paying.
              </p>
              <p>
                Checkout also needs Stripe configured on the server (Worker secrets and the Stripe Price). If it isn't,
                readers will be told checkout is unavailable. Check the mode pill above: in test mode no real payments
                are taken.
              </p>
            </>
          ) : (
            <p>
              Turn checkout off? New subscriptions can't be started. Existing subscriptions are not cancelled; manage
              those in Stripe.
            </p>
          )}
          <div className="pf-actions">
            <button
              type="button"
              className={`eu-btn eu-btn--sm ${confirming ? "eu-btn--red" : "eu-btn--blue"}`}
              disabled={busy}
              onClick={() =>
                void save(confirming, confirming ? "Checkout is ON." : "Checkout is OFF.").then((ok) => {
                  if (ok) setConfirming(null);
                })
              }
            >
              {confirming ? "Yes, turn checkout on" : "Yes, turn checkout off"}
            </button>
            <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" disabled={busy} onClick={() => setConfirming(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      <LiveStatus status={status} />
    </SettingCard>
  );
}

function BoolSetting(props: SettingProps & { label: string }) {
  const current = props.row?.value === true;
  const { status, busy, save } = useSaver(props);
  const id = useId();
  return (
    <SettingCard settingKey={props.settingKey} row={props.row}>
      <label className="pf-check" htmlFor={id}>
        <input id={id} type="checkbox" checked={current} disabled={busy} onChange={(e) => void save(e.target.checked)} />
        <span>{props.label}</span>
      </label>
      <LiveStatus status={status} />
    </SettingCard>
  );
}

/** What Stripe will actually charge, checked against the labels above (read-only). */
function StripePrices() {
  const [check, setCheck] = useState<BillingCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (fresh: boolean) => {
    setBusy(true);
    try {
      setCheck(await api.adminBillingCheck(fresh));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    void load(false);
  }, [load]);
  const money = (cents: number | null, currency: string | null) =>
    cents === null ? "?" : `${(currency ?? "").toUpperCase()} ${(cents / 100).toFixed(2)}`;

  return (
    <section className="pf-panel adm-setting" aria-labelledby="set-stripe-prices">
      <h3 id="set-stripe-prices" className="adm-h3">
        Stripe prices {check ? `(${check.livemode ? "live" : "test mode"})` : ""}
      </h3>
      <p className="pf-hint">
        Read from Stripe. Checked against the price labels above, so the site never advertises one price and charges
        another. Prices are changed in Stripe, never here.
      </p>
      {error ? <Notice kind="error">Couldn't check Stripe: {error}</Notice> : null}
      {!check && !error ? <Loading label="Checking Stripe…" /> : null}
      {check ? (
        <>
          <ul className="adm-grant-list">
            {check.plans.map((p) => (
              <li key={p.plan}>
                <strong>{p.plan === "yearly" ? "Annual" : "Monthly"}</strong>
                <span>
                  {money(p.unitAmount, p.currency)} / {p.interval ?? "?"}, {p.taxBehavior === "exclusive" ? "before tax" : p.taxBehavior ?? "tax behaviour unknown"}
                  {p.active === false ? " · ARCHIVED" : ""}
                </span>
                <span className="pf-hint adm-mono">{p.priceId}</span>
              </li>
            ))}
          </ul>
          {check.product ? (
            <p className="pf-hint">
              Product {check.product.name ?? check.product.id} · tax code {check.product.taxCode ?? "none"} · tax mode{" "}
              {check.taxMode}
            </p>
          ) : null}
          {check.problems.length > 0 ? (
            <Notice kind="error">
              {check.problems.map((t) => (
                <span key={t} className="adm-block">
                  {t}
                </span>
              ))}
            </Notice>
          ) : (
            <Notice kind="info">The labels match Stripe's prices.</Notice>
          )}
          {check.notes.length > 0 ? (
            <ul className="adm-problems">
              {check.notes.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
      <div className="pf-actions">
        <button type="button" className="pf-link-btn" disabled={busy} onClick={() => void load(true)}>
          {busy ? "Checking…" : "Check again"}
        </button>
      </div>
    </section>
  );
}

function TextSetting(props: SettingProps & { max: number; multiline?: boolean; hint?: string }) {
  const initial = asString(props.row?.value);
  const [draft, setDraft] = useState(initial);
  const { status, setStatus, busy, save } = useSaver(props);
  const id = useId();
  useEffect(() => setDraft(initial), [initial]);
  const dirty = draft !== initial;

  const submit = () => {
    const v = draft.trim();
    if (charLen(v) < 1) return setStatus({ kind: "error", text: "This can't be empty." });
    if (charLen(v) > props.max) return setStatus({ kind: "error", text: `At most ${props.max} characters.` });
    void save(v);
  };

  return (
    <SettingCard settingKey={props.settingKey} row={props.row}>
      <form
        className="pf-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="pf-field">
          <label className="pf-label" htmlFor={id}>
            {TITLES[props.settingKey]}
          </label>
          {props.multiline ? (
            <textarea id={id} className="pf-textarea" value={draft} onChange={(e) => setDraft(e.target.value)} />
          ) : (
            <input id={id} className="pf-input" value={draft} onChange={(e) => setDraft(e.target.value)} />
          )}
          <span className="adm-field-foot">
            <span className="pf-hint">{props.hint}</span>
            <CharCount value={draft} max={props.max} />
          </span>
        </div>
        {props.settingKey === "mission_message" && draft.trim() ? (
          <div>
            <span className="pf-hint">Preview</span>
            <p className="pf-mission">{draft.trim()}</p>
          </div>
        ) : null}
        <div className="pf-actions">
          <button type="submit" className="eu-btn eu-btn--blue eu-btn--sm" disabled={busy || !dirty}>
            Save
          </button>
          {dirty ? (
            <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" onClick={() => setDraft(initial)}>
              Revert
            </button>
          ) : null}
          <LiveStatus status={status} />
        </div>
      </form>
    </SettingCard>
  );
}

/**
 * premium_countries (read by the Worker at checkout; not public). Free
 * chapters are open everywhere whatever this says, and the countries Stripe
 * refuses are refused regardless.
 */
const PRE_TAX_DISPLAY_OK = ["CA", "ID", "SG", "US", "ZA"];

function CountriesSetting(props: SettingProps) {
  const obj = asObject(props.row?.value);
  const initMode = obj["mode"] === "list" || obj["mode"] === "all" ? (obj["mode"] as string) : "stripe_tax";
  const initList = Array.isArray(obj["countries"])
    ? (obj["countries"] as unknown[]).filter((c): c is string => typeof c === "string").join(", ")
    : "";
  const [mode, setMode] = useState(initMode);
  const [list, setList] = useState(initList);
  const [here, setHere] = useState<string | null>(null);
  const { status, setStatus, busy, save } = useSaver(props, false);
  const name = useId();
  useEffect(() => {
    setMode(initMode);
    setList(initList);
  }, [initMode, initList]);
  const dirty = mode !== initMode || (mode === "list" && list !== initList);

  const checkHere = () => {
    setHere("Checking…");
    api.premiumAvailability().then(
      (r) =>
        setHere(
          `From where you are now (${r.country ?? "unknown country"}): ${r.available ? "Premium can be bought" : "not sold"}` +
            (r.enabled ? "." : ", and checkout is switched off anyway."),
        ),
      (e) => setHere(`Couldn't check: ${errorText(e)}`),
    );
  };

  const submit = () => {
    if (mode !== "list") return void save({ mode });
    const { codes, bad } = parseCountryCodes(list);
    if (bad.length > 0) return setStatus({ kind: "error", text: `Not two-letter country codes: ${bad.slice(0, 5).join(", ")}` });
    if (codes.length === 0) return setStatus({ kind: "error", text: "List at least one country, or pick another option." });
    setList(codes.join(", "));
    void save({ mode: "list", countries: codes });
  };

  const options = [
    {
      value: "stripe_tax",
      label: "Countries where Stripe collects the tax (recommended)",
      hint: "The 82 countries where Managed Payments calculates, collects and files the sales tax or VAT for you.",
    },
    {
      value: "list",
      label: "Only these countries",
      hint: "Two-letter codes (US, CA, GB…). Use it to start narrower, e.g. where a pre-tax price display is allowed.",
    },
    {
      value: "all",
      label: "Everywhere Stripe allows",
      hint: "Outside the 82, Stripe sells but the tax registration and filing would be EUPHORIA's. Ask your accountant first.",
    },
  ];

  return (
    <SettingCard settingKey={props.settingKey} row={props.row}>
      <p className="pf-hint">
        Checkout is refused elsewhere (the Premium page says so). Free chapters stay open to everyone, and the
        countries Stripe refuses (such as Russia and Iran) are refused whatever you choose.
      </p>
      <fieldset className="adm-fieldset">
        <legend className="pf-label">Sell Premium in</legend>
        {options.map((o) => (
          <label key={o.value} className="adm-radio">
            <input type="radio" name={name} value={o.value} checked={mode === o.value} onChange={() => setMode(o.value)} />
            <span>
              {o.label}
              <span className="pf-hint adm-block">{o.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {mode === "list" ? (
        <>
          <textarea
            className="pf-input"
            rows={3}
            value={list}
            aria-label="Countries where Premium is sold"
            placeholder="US, CA"
            onChange={(e) => setList(e.target.value)}
          />
          <div className="pf-actions">
            <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" onClick={() => setList(PRE_TAX_DISPLAY_OK.join(", "))}>
              Use: pre-tax price display allowed ({PRE_TAX_DISPLAY_OK.join(", ")})
            </button>
          </div>
        </>
      ) : null}
      <div className="pf-actions">
        <button type="button" className="eu-btn eu-btn--blue eu-btn--sm" disabled={busy || !dirty} onClick={submit}>
          Save
        </button>
        <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" onClick={checkHere}>
          Check from here
        </button>
        <LiveStatus status={status} />
      </div>
      {here ? <p className="pf-hint">{here}</p> : null}
    </SettingCard>
  );
}

function BenefitsSetting(props: SettingProps) {
  const raw: unknown = props.row?.value;
  const initial = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  const initialKey = JSON.stringify(initial);
  const [items, setItems] = useState<string[]>(initial);
  const { status, setStatus, busy, save } = useSaver(props);
  useEffect(() => setItems(JSON.parse(initialKey) as string[]), [initialKey]);
  const dirty = JSON.stringify(items) !== initialKey;

  const submit = () => {
    const clean = items.map((s) => s.trim()).filter((s) => s !== "");
    if (clean.length === 0) return setStatus({ kind: "error", text: "Add at least one benefit." });
    if (clean.length > 12) return setStatus({ kind: "error", text: "At most 12 benefits." });
    if (clean.some((s) => charLen(s) > 200)) return setStatus({ kind: "error", text: "Each benefit can be at most 200 characters." });
    void save(clean);
  };

  return (
    <SettingCard settingKey={props.settingKey} row={props.row}>
      <ol className="adm-list-editor">
        {items.map((item, i) => (
          <li key={i}>
            <input
              className="pf-input"
              value={item}
              aria-label={`Benefit ${i + 1}`}
              onChange={(e) => setItems((l) => l.map((x, j) => (j === i ? e.target.value : x)))}
            />
            <button
              type="button"
              className="eu-btn eu-btn--plain eu-btn--sm"
              disabled={i === 0}
              aria-label={`Move benefit ${i + 1} up`}
              onClick={() => setItems((l) => moveItem(l, i, i - 1))}
            >
              ↑
            </button>
            <button
              type="button"
              className="eu-btn eu-btn--plain eu-btn--sm"
              disabled={i === items.length - 1}
              aria-label={`Move benefit ${i + 1} down`}
              onClick={() => setItems((l) => moveItem(l, i, i + 1))}
            >
              ↓
            </button>
            <button
              type="button"
              className="eu-btn eu-btn--ghost eu-btn--sm adm-danger"
              aria-label={`Remove benefit ${i + 1}`}
              onClick={() => setItems((l) => l.filter((_, j) => j !== i))}
            >
              Remove
            </button>
          </li>
        ))}
      </ol>
      <div className="pf-actions">
        <button
          type="button"
          className="eu-btn eu-btn--plain eu-btn--sm"
          disabled={items.length >= 12}
          onClick={() => setItems((l) => [...l, ""])}
        >
          Add benefit
        </button>
        <button type="button" className="eu-btn eu-btn--blue eu-btn--sm" disabled={busy || !dirty} onClick={submit}>
          Save
        </button>
        {dirty ? (
          <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" onClick={() => setItems(JSON.parse(initialKey) as string[])}>
            Revert
          </button>
        ) : null}
        <LiveStatus status={status} />
      </div>
    </SettingCard>
  );
}

const KS_STATUS = [
  { value: "prelaunch", label: "Pre-launch" },
  { value: "live", label: "Live" },
  { value: "ended", label: "Ended" },
] as const;

function KickstarterSetting(props: SettingProps) {
  const obj = asObject(props.row?.value);
  const initUrl = asString(obj["url"]);
  const initStatus = asString(obj["status"]) || "prelaunch";
  const [url, setUrl] = useState(initUrl);
  const [ks, setKs] = useState(initStatus);
  const { status, setStatus, busy, save } = useSaver(props);
  const urlId = useId();
  const statusId = useId();
  useEffect(() => {
    setUrl(initUrl);
    setKs(initStatus);
  }, [initUrl, initStatus]);

  const submit = () => {
    const u = url.trim();
    if (u !== "" && !isHttpsUrl(u)) return setStatus({ kind: "error", text: "Use a full https:// link, or leave it empty." });
    void save({ url: u === "" ? null : u, status: ks });
  };

  return (
    <SettingCard settingKey={props.settingKey} row={props.row}>
      <form
        className="pf-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="adm-row-2">
          <div className="pf-field">
            <label className="pf-label" htmlFor={urlId}>
              Campaign URL
            </label>
            <input id={urlId} className="pf-input" type="url" value={url} onChange={(e) => setUrl(e.target.value)} />
            <span className="pf-hint">Empty: the Kickstarter button points to the Founder List.</span>
          </div>
          <div className="pf-field">
            <label className="pf-label" htmlFor={statusId}>
              Status
            </label>
            <select id={statusId} className="pf-select" value={ks} onChange={(e) => setKs(e.target.value)}>
              {KS_STATUS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="pf-actions">
          <button type="submit" className="eu-btn eu-btn--blue eu-btn--sm" disabled={busy || (url === initUrl && ks === initStatus)}>
            Save
          </button>
          <LiveStatus status={status} />
        </div>
      </form>
    </SettingCard>
  );
}

function AmazonSetting(props: SettingProps) {
  const initUrl = asString(asObject(props.row?.value)["store_url"]);
  const [url, setUrl] = useState(initUrl);
  const { status, setStatus, busy, save } = useSaver(props);
  const id = useId();
  useEffect(() => setUrl(initUrl), [initUrl]);

  const submit = () => {
    const u = url.trim();
    if (u !== "" && !isHttpsUrl(u)) return setStatus({ kind: "error", text: "Use a full https:// link, or leave it empty." });
    void save({ store_url: u === "" ? null : u });
  };

  return (
    <SettingCard settingKey={props.settingKey} row={props.row}>
      <form
        className="pf-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="pf-field">
          <label className="pf-label" htmlFor={id}>
            Store URL
          </label>
          <input id={id} className="pf-input" type="url" value={url} onChange={(e) => setUrl(e.target.value)} />
        </div>
        <div className="pf-actions">
          <button type="submit" className="eu-btn eu-btn--blue eu-btn--sm" disabled={busy || url === initUrl}>
            Save
          </button>
          <LiveStatus status={status} />
        </div>
      </form>
    </SettingCard>
  );
}

function SupportEmailSetting(props: SettingProps) {
  const init = asString(props.row?.value);
  const [email, setEmail] = useState(init);
  const { status, setStatus, busy, save } = useSaver(props);
  const id = useId();
  useEffect(() => setEmail(init), [init]);

  const submit = () => {
    const v = email.trim();
    if (v !== "" && !isValidEmail(v)) return setStatus({ kind: "error", text: "Enter a valid email address, or leave it empty." });
    // A top-level JSON null can't be written through the REST API (it becomes
    // SQL NULL, which the NOT NULL column rejects). An empty string is treated
    // exactly like null by useSupportEmail(): fall back to VITE_SUPPORT_EMAIL.
    void save(v, v === "" ? "Cleared. The site uses the build-time address, if any." : "Saved.");
  };

  return (
    <SettingCard settingKey={props.settingKey} row={props.row}>
      <form
        className="pf-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="pf-field">
          <label className="pf-label" htmlFor={id}>
            Email address
          </label>
          <input
            id={id}
            className="pf-input"
            type="email"
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <span className="pf-hint">Leave empty to use the address configured at build time.</span>
        </div>
        <div className="pf-actions">
          <button type="submit" className="eu-btn eu-btn--blue eu-btn--sm" disabled={busy || email === init}>
            Save
          </button>
          <LiveStatus status={status} />
        </div>
      </form>
    </SettingCard>
  );
}
