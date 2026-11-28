/**
 * /manga/read/:slug — the full-screen chapter reader.
 *
 * Access is decided ONLY by the Worker manifest (apps/edge/src/routes/manga.ts):
 * the reader renders the page URLs it was given and nothing else. Locked pages
 * arrive with url: null and are never rendered as images; the first one is
 * replaced by the paywall panel. Signed URLs expire, so the manifest is
 * re-fetched shortly before `expiresAt` and whenever an image fails to load.
 *
 * Supports ?page=N (start page), ?preview=1 (admin preview; the server
 * decides), ?mode=paged|vertical and ?dir=rtl|ltr.
 */
import "./reader.css";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type TouchEvent as ReactTouchEvent,
} from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
import { usePageViews } from "../../useAnalytics";
import { usePageTitle } from "../../usePageTitle";
import { api, ApiError, errorMessage } from "../api";
import { useAuth } from "../auth";
import { usePublicSettings } from "../settings";
import { track } from "../track";
import type { Manifest, ReadingDirection, ViewMode } from "../types";
import { chapterLabel, Loading } from "../ui";
import {
  addBookmark,
  listBookmarks,
  loadAccount,
  loadProgress,
  localMatureAck,
  localPrefs,
  localProgress,
  removeBookmark,
  saveAccount,
  saveLocalMatureAck,
  saveLocalPrefs,
  saveLocalProgress,
  saveProgress,
  type AccountPrefs,
  type Bookmark,
} from "./readerDb";
import {
  clampIndex,
  imageErrorStep,
  indicatorText,
  isChapterComplete,
  isDoubleTap,
  keyToAction,
  navButtonAction,
  navigate,
  pageAspect,
  pageLayout,
  parseDirection,
  parsePageParam,
  parseViewMode,
  preloadUrls,
  progressPayload,
  readableBoundary,
  refreshDelayMs,
  resolvePrefs,
  savedPrefLayer,
  shouldHandleKey,
  startIndex,
  swipeAction,
  tapAction,
  tapZone,
  terminalKind,
  toggleZoom,
  zoomIn,
  zoomOut,
  ZOOM_MAX,
  ZOOM_MIN,
  type FitMode,
  type ManifestPage,
  type PrefLayer,
  type ProgressPayload,
  type ReaderAction,
  type TapPoint,
} from "./readerLogic";
import { ChapterEnd, MatureGate, Paywall, ReaderScreen } from "./ReaderPanels";

// ── Manifest loading ────────────────────────────────────────────────────────

type ManifestState =
  | { status: "loading" }
  | { status: "error"; error: unknown }
  | { status: "ready"; manifest: Manifest };

function useManifest(slug: string, preview: boolean) {
  const [state, setState] = useState<ManifestState>({ status: "loading" });
  /** Bumps after every successful re-fetch (re-signed URLs). */
  const [gen, setGen] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const keyRef = useRef("");
  const inflight = useRef<Promise<boolean> | null>(null);
  const key = `${slug}|${preview ? 1 : 0}`;

  useEffect(() => {
    keyRef.current = key;
    inflight.current = null;
    const ctrl = new AbortController();
    setState({ status: "loading" });
    api.manifest(slug, { preview, signal: ctrl.signal }).then(
      (manifest) => {
        if (!ctrl.signal.aborted) setState({ status: "ready", manifest });
      },
      (error: unknown) => {
        if (!ctrl.signal.aborted) setState({ status: "error", error });
      },
    );
    return () => ctrl.abort();
  }, [key, slug, preview, attempt]);

  /** Re-fetch in place (keeps the reader's position). Resolves false on failure. */
  const refresh = useCallback((): Promise<boolean> => {
    if (inflight.current) return inflight.current;
    const k = keyRef.current;
    const p: Promise<boolean> = api
      .manifest(slug, { preview })
      .then(
        (manifest) => {
          if (keyRef.current !== k) return false;
          setState((s) =>
            s.status === "ready" && s.manifest.chapter.id === manifest.chapter.id ? { status: "ready", manifest } : s,
          );
          setGen((g) => g + 1);
          return true;
        },
        () => false,
      )
      .finally(() => {
        if (inflight.current === p) inflight.current = null;
      });
    inflight.current = p;
    return p;
  }, [slug, preview]);

  const expiresAt = state.status === "ready" ? state.manifest.expiresAt : null;
  useEffect(() => {
    const delay = refreshDelayMs(expiresAt, Date.now());
    if (delay === null) return;
    const timer = window.setTimeout(() => void refresh(), delay);
    // Background tabs throttle timers: re-check when the reader comes back.
    const onVisible = () => {
      if (document.visibilityState !== "visible" || !expiresAt) return;
      if (Date.parse(expiresAt) - Date.now() < 60_000) void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [expiresAt, refresh]);

  const retry = useCallback(() => setAttempt((a) => a + 1), []);
  return { state, gen, refresh, retry };
}

function usePrefersReducedMotion(): boolean {
  const query = "(prefers-reduced-motion: reduce)";
  const [reduced, setReduced] = useState(
    () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(query);
    const on = () => setReduced(mq.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return reduced;
}

// ── Page ────────────────────────────────────────────────────────────────────

export function Reader() {
  const { slug = "" } = useParams();
  const [search] = useSearchParams();
  const preview = search.get("preview") === "1";
  const pageParam = parsePageParam(search.get("page"));
  const modeParam = parseViewMode(search.get("mode"));
  const dirParam = parseDirection(search.get("dir"));
  const urlPrefs = useMemo<PrefLayer>(() => ({ mode: modeParam, direction: dirParam }), [modeParam, dirParam]);
  const { state, gen, refresh, retry } = useManifest(slug, preview);
  const manifest = state.status === "ready" ? state.manifest : null;

  usePageTitle(manifest ? `${chapterLabel(manifest.chapter.number)}: ${manifest.chapter.title}` : "Reader");
  usePageViews();

  if (state.status === "loading") {
    return (
      <ReaderScreen>
        <Loading label="Loading chapter…" />
      </ReaderScreen>
    );
  }
  if (state.status === "error") return <ReaderError error={state.error} slug={slug} onRetry={retry} />;
  return (
    <ReaderView
      key={`${state.manifest.chapter.id}|${preview ? 1 : 0}`}
      manifest={state.manifest}
      gen={gen}
      refresh={refresh}
      pageParam={pageParam}
      urlPrefs={urlPrefs}
    />
  );
}

function ReaderError({ error, slug, onRetry }: { error: unknown; slug: string; onRetry: () => void }) {
  if (error instanceof ApiError && error.status === 404) {
    return (
      <ReaderScreen title="Chapter not found">
        <p className="pf-muted">This chapter doesn't exist or hasn't been released yet.</p>
        <div className="pf-actions">
          <Link to="/manga/chapters" className="eu-btn eu-btn--red">
            Browse chapters
          </Link>
          <Link to="/manga" className="eu-btn eu-btn--plain">
            Manga home
          </Link>
        </div>
      </ReaderScreen>
    );
  }
  const unavailable = error instanceof ApiError && error.status === 503;
  return (
    <ReaderScreen title={unavailable ? "The reader is unavailable" : "Couldn't load this chapter"}>
      <p className="pf-muted" role="alert">
        {unavailable ? "The manga service isn't available right now. Please try again shortly." : errorMessage(error)}
      </p>
      <div className="pf-actions">
        <button type="button" className="eu-btn eu-btn--red" onClick={onRetry}>
          Try again
        </button>
        <Link to={slug ? `/manga/chapter/${slug}` : "/manga/chapters"} className="eu-btn eu-btn--plain">
          Back to chapter
        </Link>
      </div>
    </ReaderScreen>
  );
}

// ── Reader view (manifest loaded) ───────────────────────────────────────────

type Loaded<T> = { done: false } | { done: true; value: T; failed: boolean };

interface SavedProgress {
  last_page: number;
  max_page: number;
  completed_at: string | null;
}

interface ImgState {
  failures: number;
  /** Hide the image until the manifest generation reaches this (a re-sign is in flight). */
  waitFor: number | null;
}

type Panel = null | "options" | "bookmarks";

const HIDE_AFTER_MS = 3000;

function ReaderView({
  manifest,
  gen,
  refresh,
  pageParam,
  urlPrefs,
}: {
  manifest: Manifest;
  gen: number;
  refresh: () => Promise<boolean>;
  pageParam: number | null;
  urlPrefs: PrefLayer;
}) {
  const auth = useAuth();
  const location = useLocation();
  const { settings } = usePublicSettings();
  const reducedMotion = usePrefersReducedMotion();
  const uid = auth.user?.id ?? null;
  const signedIn = uid !== null;
  const { chapter, access } = manifest;
  const chapterId = chapter.id;
  const adminPreview = access.reason === "admin_preview";
  const chapterHref = `/manga/chapter/${chapter.slug}`;
  const loginHref = `/account/login?next=${encodeURIComponent(location.pathname + location.search)}`;

  const pages = useMemo(() => [...manifest.pages].sort((a, b) => a.position - b.position), [manifest.pages]);
  const boundary = readableBoundary(pages);
  const terminal = terminalKind(pages);

  // Account row (preferences + mature acknowledgement) and saved progress.
  const [account, setAccount] = useState<Loaded<AccountPrefs | null>>({ done: false });
  const [saved, setSaved] = useState<Loaded<SavedProgress | null>>({ done: false });
  useEffect(() => {
    if (!auth.ready) return;
    if (!uid) {
      const lp = localProgress(chapterId);
      setAccount({ done: true, value: null, failed: false });
      setSaved({
        done: true,
        value: lp ? { last_page: lp.lastPage, max_page: lp.maxPage, completed_at: lp.completedAt } : null,
        failed: false,
      });
      return;
    }
    let alive = true;
    setAccount({ done: false });
    setSaved({ done: false });
    loadAccount(uid).then(
      (value) => alive && setAccount({ done: true, value, failed: false }),
      () => alive && setAccount({ done: true, value: null, failed: true }),
    );
    loadProgress(uid, chapterId).then(
      (value) => alive && setSaved({ done: true, value, failed: false }),
      () => alive && setSaved({ done: true, value: null, failed: true }),
    );
    return () => {
      alive = false;
    };
  }, [auth.ready, uid, chapterId]);
  const prepared = auth.ready && account.done && saved.done;

  // Mature-content gate.
  const [localAck] = useState(() => localMatureAck());
  const [ackedNow, setAckedNow] = useState(false);
  const matureCleared =
    !chapter.mature ||
    ackedNow ||
    (account.done && (signedIn ? account.value?.mature_ack_at != null || (account.failed && localAck) : localAck));
  const acknowledge = () => {
    const at = new Date().toISOString();
    setAckedNow(true);
    if (uid) void saveAccount(uid, { mature_ack_at: at }).catch(() => saveLocalMatureAck(at));
    else saveLocalMatureAck(at);
  };
  const showPages = prepared && matureCleared && pages.length > 0;

  // View preferences.
  const [localPref] = useState(() => localPrefs());
  const [choice, setChoice] = useState<PrefLayer>({});
  const { mode, direction } = resolvePrefs({
    choice,
    url: urlPrefs,
    saved: savedPrefLayer(signedIn, account.done ? account.value : null, localPref),
    manifest: { mode: chapter.viewMode, direction: chapter.readingDirection },
  });

  // Position.
  const [index, setIndex] = useState<number | null>(null);
  const start = startIndex({
    pageParam,
    savedLastPage: saved.done ? (saved.value?.last_page ?? null) : null,
    boundary,
  });
  const cur = clampIndex(index ?? start, boundary);
  const curRef = useRef(cur);
  curRef.current = cur;
  // Pin the start position once pages show, so a refreshed manifest (re-signed
  // URLs, or newly unlocked pages after subscribing) keeps the reader in place.
  useEffect(() => {
    if (showPages && index === null) setIndex(cur);
  }, [showPages, index, cur]);

  const [zoom, setZoom] = useState(1);
  const [fit, setFit] = useState<FitMode>("height");
  const [panel, setPanel] = useState<Panel>(null);
  const [chromeShown, setChromeShown] = useState(true);

  const persistPrefs = (patch: { view_mode?: ViewMode; reading_direction?: ReadingDirection }) => {
    if (uid) void saveAccount(uid, patch).catch(() => undefined);
    else saveLocalPrefs({ mode: patch.view_mode, direction: patch.reading_direction });
  };
  const chooseMode = (m: ViewMode) => {
    setChoice((c) => ({ ...c, mode: m }));
    setZoom(1);
    persistPrefs({ view_mode: m });
  };
  const chooseDirection = (d: ReadingDirection) => {
    setChoice((c) => ({ ...c, direction: d }));
    persistPrefs({ reading_direction: d });
  };

  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const behavior: ScrollBehavior = reducedMotion ? "auto" : "smooth";

  const scrollToSlot = useCallback((i: number, how: ScrollBehavior) => {
    const el = stageRef.current?.querySelector<HTMLElement>(`[data-slot="${i}"]`);
    el?.scrollIntoView?.({ block: "start", behavior: how });
  }, []);

  const goTo = (i: number) => {
    const next = clampIndex(i, boundary);
    setIndex(next);
    if (mode === "paged") setZoom(1);
    else scrollToSlot(next, behavior);
  };

  // Paged: each page starts at its top-left. Vertical: land on the current slot.
  useLayoutEffect(() => {
    if (!showPages || mode !== "paged") return;
    const s = stageRef.current;
    if (s) {
      s.scrollTop = 0;
      s.scrollLeft = 0;
    }
  }, [showPages, mode, cur]);
  useLayoutEffect(() => {
    if (showPages && mode === "vertical") scrollToSlot(curRef.current, "auto");
  }, [showPages, mode, scrollToSlot]);

  // Vertical: the slot crossing a band ~40% down the viewport is "current".
  useEffect(() => {
    const stage = stageRef.current;
    if (!showPages || mode !== "vertical" || !stage || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        let hit: number | null = null;
        for (const e of entries) {
          if (e.isIntersecting) hit = Number((e.target as HTMLElement).dataset["slot"]);
        }
        if (hit !== null && Number.isFinite(hit)) setIndex(hit);
      },
      { root: stage, rootMargin: "-40% 0px -59% 0px", threshold: 0 },
    );
    stage.querySelectorAll("[data-slot]").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [showPages, mode, boundary, pages]);

  // Preload the next two readable pages (paged).
  useEffect(() => {
    if (!showPages || mode !== "paged" || typeof Image === "undefined") return;
    for (const url of preloadUrls(pages, cur, 2)) {
      const img = new Image();
      img.decoding = "async";
      img.src = url;
    }
  }, [showPages, mode, cur, pages]);

  // Zoom, anchored on the tap point (or the centre for buttons).
  const zoomAnchor = useRef<{ fx: number; fy: number; cx: number; cy: number } | null>(null);
  const applyZoom = (z: number, at?: { clientX: number; clientY: number }) => {
    const stage = stageRef.current;
    if (stage) {
      const rect = stage.getBoundingClientRect();
      const cx = at ? at.clientX - rect.left : stage.clientWidth / 2;
      const cy = at ? at.clientY - rect.top : stage.clientHeight / 2;
      zoomAnchor.current = {
        fx: (stage.scrollLeft + cx) / (stage.scrollWidth || 1),
        fy: (stage.scrollTop + cy) / (stage.scrollHeight || 1),
        cx,
        cy,
      };
    }
    setZoom(Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z)));
  };
  useLayoutEffect(() => {
    const a = zoomAnchor.current;
    const stage = stageRef.current;
    zoomAnchor.current = null;
    if (!a || !stage) return;
    stage.scrollLeft = a.fx * stage.scrollWidth - a.cx;
    stage.scrollTop = a.fy * stage.scrollHeight - a.cy;
  }, [zoom]);

  // Toolbar auto-hide (paged reading only; never while a panel or the paywall/end is up).
  const hideTimer = useRef<number | null>(null);
  const autoHide = showPages && mode === "paged" && panel === null && cur < boundary;
  const autoHideRef = useRef(autoHide);
  autoHideRef.current = autoHide;
  const clearHide = useCallback(() => {
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    hideTimer.current = null;
  }, []);
  const scheduleHide = useCallback(() => {
    clearHide();
    if (!autoHideRef.current) return;
    hideTimer.current = window.setTimeout(() => {
      hideTimer.current = null;
      const active = document.activeElement;
      // A keyboard user working the toolbar keeps it.
      if (active instanceof Element && active.closest("[data-chrome]")) return;
      setChromeShown(false);
    }, HIDE_AFTER_MS);
  }, [clearHide]);
  const showChrome = useCallback(() => {
    setChromeShown(true);
    scheduleHide();
  }, [scheduleHide]);
  useEffect(() => {
    if (autoHide) {
      scheduleHide();
      return;
    }
    clearHide();
    if (panel !== null || cur >= boundary) setChromeShown(true);
  }, [autoHide, panel, cur, boundary, scheduleHide, clearHide]);
  useEffect(() => clearHide, [clearHide]);
  const toggleChrome = () => {
    if (chromeShown) {
      clearHide();
      setChromeShown(false);
    } else showChrome();
  };

  // Fullscreen (control hidden where the API is unsupported, e.g. iPhone Safari).
  const [fsSupported] = useState(() => typeof document !== "undefined" && document.fullscreenEnabled === true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    const on = () => setIsFullscreen(document.fullscreenElement != null);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  const toggleFullscreen = () => {
    const done = document.fullscreenElement ? document.exitFullscreen?.() : rootRef.current?.requestFullscreen?.();
    void done?.catch(() => undefined);
  };

  // Image failures: one automatic re-sign per page, then a manual Reload.
  const [imgState, setImgState] = useState<Record<number, ImgState>>({});
  const imgRef = useRef(imgState);
  imgRef.current = imgState;
  const loadedSrc = useRef(new Map<number, string>());
  const resign = (positions: number[]) => {
    void refresh().then((ok) => {
      if (ok) return;
      setImgState((s) => {
        const n = { ...s };
        for (const p of positions) n[p] = { failures: Math.max(2, n[p]?.failures ?? 2), waitFor: null };
        return n;
      });
    });
  };
  const onImgError = (pos: number) => {
    loadedSrc.current.delete(pos);
    const failures = (imgRef.current[pos]?.failures ?? 0) + 1;
    const retry = imageErrorStep(failures) === "retry";
    const next = { ...imgRef.current, [pos]: { failures, waitFor: retry ? gen + 1 : null } };
    imgRef.current = next;
    setImgState(next);
    if (retry) resign([pos]);
  };
  const reloadPage = (pos: number) => {
    const next = { ...imgRef.current, [pos]: { failures: 1, waitFor: gen + 1 } };
    imgRef.current = next;
    setImgState(next);
    resign([pos]);
  };

  // Progress: debounced save, flushed on pagehide / hidden tab / leaving the reader.
  const baseRef = useRef<{ max_page: number; completed_at: string | null } | null>(null);
  const pendingRef = useRef<ProgressPayload | null>(null);
  const flushRef = useRef<() => void>(() => undefined);
  flushRef.current = () => {
    const p = pendingRef.current;
    pendingRef.current = null;
    if (!p) return;
    if (uid) {
      // Without the saved row we'd risk lowering max_page: skip rather than clobber.
      if (saved.done && saved.failed) return;
      void saveProgress(uid, p).catch(() => undefined);
    } else saveLocalProgress(p);
  };
  useEffect(() => {
    if (!saved.done) return;
    baseRef.current = saved.value ? { max_page: saved.value.max_page, completed_at: saved.value.completed_at } : null;
  }, [saved]);
  useEffect(() => {
    if (!showPages || adminPreview) return;
    const p = progressPayload({
      chapterId,
      index: cur,
      boundary,
      pageCount: pages.length,
      entitled: access.entitled,
      previous: baseRef.current,
      now: new Date(),
    });
    if (!p) return;
    baseRef.current = { max_page: p.max_page, completed_at: p.completed_at ?? baseRef.current?.completed_at ?? null };
    pendingRef.current = p;
    const t = window.setTimeout(() => flushRef.current(), 1500);
    return () => window.clearTimeout(t);
  }, [showPages, adminPreview, chapterId, cur, boundary, pages.length, access.entitled]);
  useEffect(() => {
    const flush = () => flushRef.current();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      flush();
    };
  }, []);

  // Analytics (admin previews are not reader traffic).
  const sent = useRef({ open: false, paywall: false, complete: false });
  useEffect(() => {
    if (adminPreview || sent.current.open) return;
    sent.current.open = true;
    track("chapter_open", { chapterId });
  }, [adminPreview, chapterId]);
  useEffect(() => {
    if (!showPages || adminPreview) return;
    if (!sent.current.paywall && terminal === "paywall" && cur >= boundary) {
      sent.current.paywall = true;
      track("paywall_view", { chapterId });
    }
    if (
      !sent.current.complete &&
      isChapterComplete({ index: cur, boundary, pageCount: pages.length, entitled: access.entitled })
    ) {
      sent.current.complete = true;
      track("chapter_complete", { chapterId });
    }
  }, [showPages, adminPreview, terminal, cur, boundary, pages.length, access.entitled, chapterId]);

  // Bookmarks (signed in).
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [bmBusy, setBmBusy] = useState(false);
  const [bmError, setBmError] = useState<string | null>(null);
  useEffect(() => {
    if (!uid) {
      setBookmarks([]);
      return;
    }
    let alive = true;
    listBookmarks(uid, chapterId).then(
      (b) => alive && setBookmarks(b),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [uid, chapterId]);
  const currentPage = cur < boundary ? cur + 1 : null;
  const currentBookmark = currentPage === null ? undefined : bookmarks.find((b) => b.page === currentPage);
  const toggleBookmark = async () => {
    if (!uid || currentPage === null || bmBusy) return;
    setBmBusy(true);
    setBmError(null);
    try {
      if (currentBookmark) {
        await removeBookmark(uid, currentBookmark.id);
        setBookmarks((bs) => bs.filter((b) => b.id !== currentBookmark.id));
      } else {
        const b = await addBookmark(uid, chapterId, currentPage);
        if (b) setBookmarks((bs) => [...bs, b].sort((x, y) => x.page - y.page));
        else setBookmarks(await listBookmarks(uid, chapterId));
      }
    } catch {
      setBmError("Couldn't update your bookmark. Please try again.");
    } finally {
      setBmBusy(false);
    }
  };

  // Input: keyboard, taps, swipes.
  const run = (action: ReaderAction) => {
    const stage = stageRef.current;
    const h = stage?.clientHeight ?? 0;
    const w = stage?.clientWidth ?? 0;
    const by = (top: number, left: number) => stage?.scrollBy?.({ top, left, behavior });
    switch (action) {
      case "next":
      case "prev":
      case "first":
      case "last":
        goTo(navigate(cur, action, boundary));
        return;
      case "scrollDown":
        return by(h * 0.15, 0);
      case "scrollUp":
        return by(-h * 0.15, 0);
      case "screenDown":
        return by(h * 0.85, 0);
      case "screenUp":
        return by(-h * 0.85, 0);
      case "panLeft":
        return by(0, -w * 0.2);
      case "panRight":
        return by(0, w * 0.2);
      case "panUp":
        return by(-h * 0.2, 0);
      case "panDown":
        return by(h * 0.2, 0);
    }
  };

  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keyHandler.current = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    if (e.key === "Escape") {
      if (panel !== null) {
        e.preventDefault();
        setPanel(null);
      } else if (document.fullscreenElement) {
        void document.exitFullscreen?.()?.catch(() => undefined);
      }
      return;
    }
    if (!showPages) return;
    const t = e.target instanceof HTMLElement ? e.target : null;
    const ok = shouldHandleKey({
      key: e.key,
      altKey: e.altKey,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      tagName: t?.tagName,
      isContentEditable: t?.isContentEditable,
      role: t?.getAttribute("role"),
    });
    if (!ok) return;
    const action = keyToAction(e.key, { mode, direction, shift: e.shiftKey, zoomed: zoom > 1 });
    if (!action) return;
    e.preventDefault();
    run(action);
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => keyHandler.current(e);
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  const lastTap = useRef<TapPoint | null>(null);
  const pendingTap = useRef<number | null>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  useEffect(
    () => () => {
      if (pendingTap.current !== null) window.clearTimeout(pendingTap.current);
    },
    [],
  );

  const onStageClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    const target = e.target as Element;
    if (target.closest("a,button,input,select,textarea,label,[data-no-tap]")) return;
    const stage = stageRef.current;
    if (!stage) return;
    if (panel !== null) {
      // A tap outside the open popover just closes it.
      setPanel(null);
      return;
    }
    const rect = stage.getBoundingClientRect();
    const action = tapAction(tapZone(e.clientX - rect.left, rect.width), { mode, direction, zoomed: zoom > 1 });
    if (pendingTap.current !== null) {
      window.clearTimeout(pendingTap.current);
      pendingTap.current = null;
    }
    // Edge taps turn the page immediately.
    if (action !== "toggleToolbar") {
      lastTap.current = null;
      goTo(navigate(cur, action, boundary));
      return;
    }
    // Middle (or zoomed / vertical): wait briefly to tell a double tap (zoom) from a single (toolbar).
    const pt: TapPoint = { t: e.timeStamp || Date.now(), x: e.clientX, y: e.clientY };
    if (isDoubleTap(lastTap.current, pt)) {
      lastTap.current = null;
      applyZoom(toggleZoom(zoom), { clientX: e.clientX, clientY: e.clientY });
      return;
    }
    lastTap.current = pt;
    pendingTap.current = window.setTimeout(() => {
      pendingTap.current = null;
      toggleChrome();
    }, 280);
  };
  const onTouchStart = (e: ReactTouchEvent<HTMLDivElement>) => {
    const t = e.touches[0];
    touchStart.current = e.touches.length === 1 && t ? { x: t.clientX, y: t.clientY } : null;
  };
  const onTouchEnd = (e: ReactTouchEvent<HTMLDivElement>) => {
    const s = touchStart.current;
    touchStart.current = null;
    const t = e.changedTouches[0];
    if (!s || !t || mode !== "paged" || zoom > 1) return;
    const a = swipeAction(t.clientX - s.x, t.clientY - s.y, direction);
    if (!a) return;
    suppressClick.current = true;
    window.setTimeout(() => {
      suppressClick.current = false;
    }, 400);
    goTo(navigate(cur, a, boundary));
  };

  // ── Render ────────────────────────────────────────────────────────────────

  if (!prepared) {
    return (
      <ReaderScreen>
        <Loading label="Opening chapter…" />
      </ReaderScreen>
    );
  }
  if (!matureCleared) {
    return <MatureGate warning={chapter.contentWarning} chapterHref={chapterHref} onContinue={acknowledge} />;
  }
  if (pages.length === 0) {
    return (
      <ReaderScreen title={`${chapterLabel(chapter.number)}: ${chapter.title}`}>
        <p className="pf-muted">This chapter has no pages yet.</p>
        <div className="pf-actions">
          <Link to={chapterHref} className="eu-btn eu-btn--plain">
            Back to chapter
          </Link>
        </div>
      </ReaderScreen>
    );
  }

  const pageMedia = (p: ManifestPage, layout: string, eager: boolean) => {
    if (!p.url || p.locked) return null; // a locked page is never rendered
    const st = imgState[p.position];
    if (st?.waitFor != null && gen < st.waitFor) {
      return (
        <div className="rdr-img-status" role="status">
          Loading page {p.position}…
        </div>
      );
    }
    if (st && st.waitFor === null && imageErrorStep(st.failures) === "manual") {
      return (
        <div className="rdr-img-status" data-no-tap="">
          <p>Page {p.position} didn't load.</p>
          <button type="button" className="eu-btn eu-btn--plain eu-btn--sm" onClick={() => reloadPage(p.position)}>
            Reload
          </button>
        </div>
      );
    }
    const src = loadedSrc.current.get(p.position) ?? p.url;
    return (
      <img
        key={`${p.position}-${st?.failures ?? 0}`}
        className={`rdr-img rdr-img--${layout}`}
        src={src}
        alt={p.alt ?? `Page ${p.position}`}
        width={p.width ?? undefined}
        height={p.height ?? undefined}
        loading={eager ? "eager" : "lazy"}
        decoding="async"
        draggable={false}
        onLoad={() => loadedSrc.current.set(p.position, src)}
        onError={() => onImgError(p.position)}
      />
    );
  };

  const viewerPremium = auth.me?.premium.active === true && !access.entitled;
  const terminalPanel =
    terminal === "paywall" ? (
      <Paywall
        manifest={manifest}
        settings={settings}
        signedIn={signedIn}
        accountsEnabled={auth.configured}
        viewerPremium={viewerPremium}
        loginHref={loginHref}
        chapterHref={chapterHref}
        onReload={() => void refresh()}
      />
    ) : (
      <ChapterEnd
        manifest={manifest}
        settings={settings}
        signedIn={signedIn}
        hasPremium={auth.me ? auth.me.premium.active : null}
      />
    );

  let stageContent;
  if (mode === "paged") {
    const p = cur < boundary ? pages[cur] : undefined;
    const layout = p ? pageLayout(p, fit) : "panel";
    stageContent = p ? (
      <div key={`p${cur}`} className={`rdr-slot rdr-slot--${layout}`} data-slot={cur}>
        {pageMedia(p, layout, true)}
      </div>
    ) : (
      <div className="rdr-slot rdr-slot--panel" data-slot={boundary}>
        {terminalPanel}
      </div>
    );
  } else {
    stageContent = (
      <div className="rdr-column">
        {pages.slice(0, boundary).map((p, i) => (
          <div key={p.position} className={`rdr-vpage${pageAspect(p) ? "" : " rdr-vpage--nodims"}`} data-slot={i}>
            {pageMedia(p, "column", Math.abs(i - cur) <= 1)}
          </div>
        ))}
        <div className="rdr-vpanel" data-slot={boundary}>
          {terminalPanel}
        </div>
      </div>
    );
  }

  const navButton = (side: "left" | "right") => {
    const action = navButtonAction(side, mode, direction);
    const disabled = action === "prev" ? cur <= 0 : cur >= boundary;
    return (
      <button
        type="button"
        className="rdr-btn rdr-btn--nav"
        onClick={() => goTo(navigate(cur, action, boundary))}
        disabled={disabled}
        aria-label={action === "next" ? "Next page" : "Previous page"}
      >
        {side === "left" ? <span aria-hidden="true">‹</span> : null}
        <span className="rdr-hide-xs">{action === "next" ? "Next" : "Prev"}</span>
        {side === "right" ? <span aria-hidden="true">›</span> : null}
      </button>
    );
  };

  const zoomControls = (
    <>
      <button
        type="button"
        className="rdr-btn"
        onClick={() => applyZoom(zoomOut(zoom))}
        disabled={zoom <= ZOOM_MIN}
        aria-label="Zoom out"
      >
        −
      </button>
      <span className="rdr-zoom-level">
        <span className="rdr-sr">Zoom </span>
        {Math.round(zoom * 100)}%
      </span>
      <button
        type="button"
        className="rdr-btn"
        onClick={() => applyZoom(zoomIn(zoom))}
        disabled={zoom >= ZOOM_MAX}
        aria-label="Zoom in"
      >
        +
      </button>
    </>
  );

  const seg = <T extends string>(value: T, current: T, label: string, onPick: (v: T) => void) => (
    <button type="button" className="rdr-btn rdr-seg" aria-pressed={value === current} onClick={() => onPick(value)}>
      {label}
    </button>
  );
  const pickFit = (f: FitMode) => {
    setFit(f);
    setZoom(1);
  };

  const hidden = !chromeShown;
  const style = { "--rdr-z": String(zoom) } as CSSProperties;

  return (
    <div
      ref={rootRef}
      className={`rdr rdr--${mode}${hidden ? " rdr--chrome-hidden" : ""}${adminPreview ? " rdr--preview" : ""}`}
      style={style}
      onPointerMove={(e) => {
        if (e.pointerType === "mouse" && autoHide) showChrome();
      }}
    >
      <div className="rdr-top">
        {adminPreview ? (
          <p className="rdr-banner" role="status">
            Admin preview — not visible to readers
          </p>
        ) : null}
        <header className="rdr-bar rdr-bar--top" data-chrome="" data-hidden={hidden || undefined} onFocus={showChrome}>
          <Link to={chapterHref} className="rdr-btn rdr-back" aria-label={`Back to ${chapterLabel(chapter.number)}`}>
            <span aria-hidden="true">‹</span>
            <span className="rdr-hide-xs">Back</span>
          </Link>
          <h1 className="rdr-title">
            <span className="rdr-title__num">{chapterLabel(chapter.number)}</span>
            <span className="rdr-title__name">{chapter.title}</span>
          </h1>
          <p className="rdr-indicator" aria-live="polite" aria-atomic="true">
            {indicatorText(cur, pages)}
          </p>
          {fsSupported ? (
            <button
              type="button"
              className="rdr-btn"
              onClick={toggleFullscreen}
              aria-pressed={isFullscreen}
              aria-label={isFullscreen ? "Exit full screen" : "Full screen"}
            >
              <span aria-hidden="true">{isFullscreen ? "⤡" : "⤢"}</span>
            </button>
          ) : null}
        </header>
      </div>

      <div ref={stageRef} className="rdr-stage" onClick={onStageClick} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        {stageContent}
      </div>

      <footer className="rdr-bar rdr-bar--bottom" data-chrome="" data-hidden={hidden || undefined} onFocus={showChrome}>
        {panel === "options" ? (
          <section id="rdr-options" className="rdr-popover" aria-labelledby="rdr-options-title">
            <h2 id="rdr-options-title" className="rdr-popover__title">
              Reader options
            </h2>
            <div className="rdr-popover__row" role="group" aria-label="View mode">
              <span className="rdr-popover__label" aria-hidden="true">
                View
              </span>
              {seg<ViewMode>("paged", mode, "Paged", chooseMode)}
              {seg<ViewMode>("vertical", mode, "Vertical", chooseMode)}
            </div>
            {mode === "paged" ? (
              <>
                <div className="rdr-popover__row" role="group" aria-label="Reading direction">
                  <span className="rdr-popover__label" aria-hidden="true">
                    Direction
                  </span>
                  {seg<ReadingDirection>("rtl", direction, "Right to left", chooseDirection)}
                  {seg<ReadingDirection>("ltr", direction, "Left to right", chooseDirection)}
                </div>
                <div className="rdr-popover__row" role="group" aria-label="Fit">
                  <span className="rdr-popover__label" aria-hidden="true">
                    Fit
                  </span>
                  {seg<FitMode>("height", fit, "Fit height", pickFit)}
                  {seg<FitMode>("width", fit, "Fit width", pickFit)}
                </div>
              </>
            ) : null}
            <div className="rdr-popover__row" role="group" aria-label="Zoom">
              <span className="rdr-popover__label" aria-hidden="true">
                Zoom
              </span>
              {zoomControls}
            </div>
            <p className="rdr-popover__hint">
              {mode === "paged"
                ? `Arrow keys turn pages (${direction === "rtl" ? "← is next" : "→ is next"}). Double-tap to zoom.`
                : "Scroll to read. Double-tap to zoom."}
            </p>
          </section>
        ) : null}
        {panel === "bookmarks" ? (
          <section id="rdr-bookmarks" className="rdr-popover" aria-labelledby="rdr-bm-title">
            <h2 id="rdr-bm-title" className="rdr-popover__title">
              Bookmarks
            </h2>
            {bookmarks.length === 0 ? (
              <p className="rdr-popover__hint">No bookmarks in this chapter yet.</p>
            ) : (
              <ul className="rdr-bm-list">
                {bookmarks.map((b) => (
                  <li key={b.id}>
                    <button
                      type="button"
                      className="rdr-btn rdr-bm-jump"
                      onClick={() => {
                        goTo(b.page - 1);
                        setPanel(null);
                      }}
                    >
                      Page {b.page}
                      {b.page > boundary ? " (members only)" : ""}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : null}
        {bmError ? (
          <p className="rdr-bar__error" role="alert">
            {bmError}
          </p>
        ) : null}
        <div className="rdr-bar__row">
          {navButton("left")}
          <div className="rdr-bar__tools">
            <span className="rdr-zoom-inline">{zoomControls}</span>
            {signedIn ? (
              <>
                <button
                  type="button"
                  className="rdr-btn"
                  onClick={() => void toggleBookmark()}
                  disabled={currentPage === null || bmBusy}
                  aria-pressed={currentBookmark !== undefined}
                  aria-label={
                    currentPage === null
                      ? "Bookmark (not available here)"
                      : currentBookmark
                        ? `Remove bookmark from page ${currentPage}`
                        : `Bookmark page ${currentPage}`
                  }
                >
                  <span aria-hidden="true">{currentBookmark ? "★" : "☆"}</span>
                </button>
                <button
                  type="button"
                  className="rdr-btn"
                  aria-expanded={panel === "bookmarks"}
                  aria-controls={panel === "bookmarks" ? "rdr-bookmarks" : undefined}
                  onClick={() => setPanel((p) => (p === "bookmarks" ? null : "bookmarks"))}
                >
                  Bookmarks
                </button>
              </>
            ) : auth.configured ? (
              <Link to={loginHref} className="rdr-btn rdr-signin">
                Sign in to bookmark
              </Link>
            ) : null}
            <button
              type="button"
              className="rdr-btn"
              aria-expanded={panel === "options"}
              aria-controls={panel === "options" ? "rdr-options" : undefined}
              onClick={() => setPanel((p) => (p === "options" ? null : "options"))}
            >
              Options
            </button>
          </div>
          {navButton("right")}
        </div>
      </footer>
    </div>
  );
}
