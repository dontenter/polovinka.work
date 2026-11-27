"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Heart, Moon, RefreshCw, Search, Sun, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { assessorThemeCookie, type AssessorTheme } from "@/lib/assessor-theme";

type Status = "pending" | "clear" | "flagged" | "unavailable";
type HistoryStatus = Exclude<Status, "pending"> | "favourites" | "ai-slope";
type Game = {
  id: string; title: string; published_at: string; game_url: string; launch_url: string | null;
  first_seen_at: string; status: Status; reason: string | null; reviewed_at: string | null; is_favourite: boolean; is_ai_slop: boolean;
};
const historyFilters: { id: HistoryStatus; label: string }[] = [
  { id: "flagged", label: "Flagged" },
  { id: "clear", label: "No prohibited content" },
  { id: "unavailable", label: "Not loading" },
  { id: "favourites", label: "❤️ Good games" },
  { id: "ai-slope", label: "💩 AI-slope" },
];
const slideDuration = 500;
const formatDate = (value: string) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));

export default function AssessorPage({ initialTheme }: { initialTheme: AssessorTheme }) {
  const [theme, setTheme] = useState(initialTheme);
  const [view, setView] = useState<"review" | "history">("review");
  const [historyStatus, setHistoryStatus] = useState<HistoryStatus>("flagged");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [games, setGames] = useState<Game[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [frameUrls, setFrameUrls] = useState<Record<string, string | null>>({});
  const requestedFrames = useRef(new Set<string>());
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [noteOpen, setNoteOpen] = useState(false);
  const noteDialog = useRef<HTMLDialogElement>(null);
  const [saving, setSaving] = useState(false);
  const [qualitySaving, setQualitySaving] = useState<string | null>(null);
  const [slide, setSlide] = useState<{ from: Game; toId: string } | null>(null);
  const slideTimer = useRef<number | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState("");
  const [syncError, setSyncError] = useState("");
  const [reloadVersion, setReloadVersion] = useState(0);
  const syncingRef = useRef(false);
  const loadSequence = useRef(0);
  const errorColor = theme === "dark" ? "text-red-300" : "text-red-800";
  const errorBannerStyle = "mb-4 rounded-md border border-red-400/30 bg-red-500/10 p-3 text-sm " + errorColor;

  useEffect(() => {
    // A client-side navigation can reuse a page rendered before the preference changed.
    setTheme(document.cookie.split(/;\s*/).includes(assessorThemeCookie + "=light") ? "light" : "dark");
  }, []);

  function chooseTheme(next: AssessorTheme) {
    setTheme(next);
    const secure = window.location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${assessorThemeCookie}=${next}; Path=/lab/assessor; Max-Age=31536000; SameSite=Lax${secure}`;
  }

  const status: Status | "favourites" | "ai-slope" = view === "review" ? "pending" : historyStatus;
  const current = view === "review" ? games.find(game => game.id === currentId) ?? games[0] : undefined;
  const nextGame = current ? games.find(game => game.id !== current.id) : undefined;
  const stagedGames = [current, nextGame]
    .filter((game): game is Game => Boolean(game))
    .filter((game, index, all) => all.findIndex(other => other.id === game.id) === index);

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ status, page: String(page), search: view === "history" ? query : "" });
      const response = await fetch("/api/lab/assessor?" + params, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load games");
      if (sequence !== loadSequence.current) return;
      setGames(data.games);
      setTotal(data.total);
      if (view === "review") {
        setCurrentId(previous => previous && data.games.some((game: Game) => game.id === previous)
          ? previous : data.games[0]?.id ?? null);
      }
    } catch (cause) {
      if (sequence === loadSequence.current) setError(cause instanceof Error ? cause.message : "Could not load games");
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }, [status, page, query, view, reloadVersion]);

  const sync = useCallback(async () => {
    if (syncingRef.current) return;
    syncingRef.current = true;
    setSyncing(true);
    setSyncError("");
    try {
      const response = await fetch("/api/lab/assessor/sync", { method: "POST", cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not check for new games");
      if (data.status === "updated") {
        setSyncMessage((data.added ? "New games added: " + data.added : "No new games found") +
          (data.backfillDone === false ? ". Catching up; remaining games will be checked on the next sync." : ""));
        setReloadVersion(value => value + 1);
      } else if (data.status === "paused") {
        setSyncMessage("New game intake stopped. Reviewing games published before November 27, 2026.");
      } else setSyncMessage("Catalog checked within the last 5 minutes");
    } catch (cause) {
      setSyncError(cause instanceof Error ? cause.message : "Could not check for new games");
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    void sync();
    const timer = window.setInterval(() => void sync(), 5 * 60 * 1000);
    const onVisible = () => { if (document.visibilityState === "visible") void sync(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [sync]);

  useEffect(() => {
    if (view !== "review") return;
    for (const id of [current?.id, nextGame?.id]) {
      if (!id || requestedFrames.current.has(id)) continue;
      requestedFrames.current.add(id);
      void fetch("/api/lab/assessor/" + id + "/launch", { cache: "no-store" })
        .then(async response => {
          const data = await response.json();
          if (!response.ok || typeof data.url !== "string") throw new Error("Could not load game");
          if (requestedFrames.current.has(id)) setFrameUrls(previous => ({ ...previous, [id]: data.url }));
        })
        .catch(() => {
          if (requestedFrames.current.has(id)) setFrameUrls(previous => ({ ...previous, [id]: null }));
        });
    }
  }, [view, current?.id, nextGame?.id, frameUrls]);

  useEffect(() => () => {
    if (slideTimer.current !== null) window.clearTimeout(slideTimer.current);
  }, []);

  useEffect(() => {
    const dialog = noteDialog.current;
    if (!dialog) return;
    if (noteOpen && !dialog.open) dialog.showModal();
    if (!noteOpen && dialog.open) dialog.close();
  }, [noteOpen]);

  function retryFrame(id: string) {
    requestedFrames.current.delete(id);
    setFrameUrls(previous => {
      const next = { ...previous };
      delete next[id];
      return next;
    });
  }

  async function answer(decision: Exclude<Status, "pending">, reviewedNote = "") {
    if (!current || saving || slide) return;
    const reviewedGame = current;
    const reviewedId = reviewedGame.id;
    const nextId = nextGame?.id ?? null;
    setSaving(true);
    setError("");
    if (nextId) {
      setSlide({ from: reviewedGame, toId: nextId });
      slideTimer.current = window.setTimeout(() => {
        setSlide(null);
        slideTimer.current = null;
      }, slideDuration);
    }
    setGames(previous => previous.filter(game => game.id !== reviewedId));
    setCurrentId(nextId);
    setTotal(previous => Math.max(0, previous - 1));
    setNote("");
    try {
      const response = await fetch("/api/lab/assessor/" + reviewedId, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: decision, reason: reviewedNote.trim() }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save review");
      requestedFrames.current.delete(reviewedId);
      setFrameUrls(previous => {
        const next = { ...previous };
        delete next[reviewedId];
        return next;
      });
      setReloadVersion(value => value + 1);
    } catch (cause) {
      if (slideTimer.current !== null) window.clearTimeout(slideTimer.current);
      slideTimer.current = null;
      setSlide(null);
      setGames(previous => [reviewedGame, ...previous.filter(game => game.id !== reviewedId)]);
      setCurrentId(reviewedId);
      setTotal(previous => previous + 1);
      setNote(reviewedNote);
      if (decision === "flagged") setNoteOpen(true);
      setError(cause instanceof Error ? cause.message : "Could not save review");
    } finally { setSaving(false); }
  }

  async function toggleQuality(game: Game, kind: "favourite" | "aiSlop") {
    if (qualitySaving || saving || slide) return;
    const selected = !(kind === "favourite" ? game.is_favourite : game.is_ai_slop);
    const update = kind === "favourite"
      ? { is_favourite: selected, is_ai_slop: selected ? false : game.is_ai_slop }
      : { is_ai_slop: selected, is_favourite: selected ? false : game.is_favourite };
    setQualitySaving(game.id);
    setError("");
    setGames(previous => previous.map(item => item.id === game.id ? { ...item, ...update } : item));
    try {
      const response = await fetch("/api/lab/assessor/" + game.id, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [kind]: selected }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save quality mark");
      if (view === "history" && (historyStatus === "favourites" || historyStatus === "ai-slope")) setReloadVersion(value => value + 1);
    } catch (cause) {
      setGames(previous => previous.map(item => item.id === game.id
        ? { ...item, is_favourite: game.is_favourite, is_ai_slop: game.is_ai_slop } : item));
      setError(cause instanceof Error ? cause.message : "Could not save quality mark");
    } finally { setQualitySaving(null); }
  }

  function switchView(next: "review" | "history") {
    setView(next); setPage(1); setGames([]); setError(""); setNote(""); setNoteOpen(false);
  }

  return (
    <main data-assessor-theme={theme} className="container mx-auto max-w-[1600px] px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-widest text-muted-foreground">Lab / Content review</p>
          <h1 className="text-3xl font-semibold tracking-tight">Content Assessor</h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div role="group" aria-label="Color theme" className="inline-flex gap-1 rounded-lg border border-border bg-card p-1">
            <Button type="button" variant="ghost" size="sm" aria-pressed={theme === "light"}
              className="h-7 px-2 text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground focus-visible:ring-accent focus-visible:ring-offset-background"
              onClick={() => chooseTheme("light")}>
              <Sun aria-hidden="true" /> Light
            </Button>
            <Button type="button" variant="ghost" size="sm" aria-pressed={theme === "dark"}
              className="h-7 px-2 text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground focus-visible:ring-accent focus-visible:ring-offset-background"
              onClick={() => chooseTheme("dark")}>
              <Moon aria-hidden="true" /> Dark
            </Button>
          </div>
          <Button variant="outline" size="sm" onClick={() => void sync()} disabled={syncing}>
            <RefreshCw className={"mr-2 h-4 w-4 " + (syncing ? "animate-spin" : "")} />
            {syncing ? "Checking…" : "Check for new games"}
          </Button>
        </div>
      </div>
      <div className="mb-5 flex items-center gap-2 border-b border-border pb-4">
        <button type="button" disabled={saving || Boolean(qualitySaving) || Boolean(slide)} onClick={() => switchView("review")}
          className={"rounded-md border px-4 py-2 text-sm font-medium " + (view === "review" ? "border-border bg-muted" : "border-transparent text-muted-foreground hover:bg-muted")}>
          Review {view === "review" && !loading ? "(" + total + ")" : ""}
        </button>
        <button type="button" disabled={saving || Boolean(qualitySaving) || Boolean(slide)} onClick={() => switchView("history")}
          className={"rounded-md border px-4 py-2 text-sm font-medium " + (view === "history" ? "border-border bg-muted" : "border-transparent text-muted-foreground hover:bg-muted")}>
          History
        </button>
      </div>
      {error && <p role="alert" className={errorBannerStyle}>{error}</p>}
      {syncError && <p role="alert" className={errorBannerStyle}>{syncError}</p>}
      {syncMessage && !syncError && <p role="status" className="mb-4 text-xs text-muted-foreground">{syncMessage}</p>}

      {view === "review" ? (
        current ? (
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1.9fr)_minmax(320px,0.85fr)]">
            <section className="overflow-hidden rounded-xl border border-border bg-black">
              <div className="relative h-[calc(65vh+4rem)] min-h-[584px] max-h-[964px]">
                {stagedGames.map(game => {
                  const active = game.id === current.id;
                  return (
                    <div key={game.id} aria-hidden={!active}
                      className={"absolute inset-0 flex h-full flex-col bg-black " + (active ? "z-10 visible pointer-events-auto" : "z-0 invisible pointer-events-none")}>
                      <div className="flex h-16 shrink-0 items-center justify-between gap-3 bg-card px-4 text-foreground">
                        <div className="min-w-0">
                          <h2 className="truncate font-semibold">{game.title}</h2>
                          <p className="text-xs text-muted-foreground">Added to queue {formatDate(game.first_seen_at)} · {game.id}</p>
                        </div>
                        <span className="shrink-0 text-xs text-muted-foreground">{total} waiting</span>
                      </div>
                      <div className="relative min-h-0 flex-1">
                        {frameUrls[game.id] ? (
                          <iframe title={game.title} src={frameUrls[game.id] ?? undefined}
                            className="h-full w-full border-0" loading="eager"
                            allow="autoplay; fullscreen; gamepad; clipboard-read; clipboard-write"
                            sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-orientation-lock allow-presentation"
                            referrerPolicy="no-referrer" allowFullScreen />
                        ) : (
                          <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-sm text-white/70">
                            <span>{frameUrls[game.id] === null ? "Could not load this game." : "Loading game…"}</span>
                            {frameUrls[game.id] === null && <Button variant="secondary" size="sm" onClick={() => retryFrame(game.id)}>Retry</Button>}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
                {slide?.toId === current.id && (
                  <div aria-hidden="true" className="assessor-slide-cover pointer-events-none absolute inset-0 z-20 flex flex-col bg-black">
                    <div className="flex h-16 shrink-0 items-center bg-card px-4 text-foreground">
                      <span className="truncate font-semibold">{slide.from.title}</span>
                    </div>
                    <div className="min-h-0 flex-1 bg-neutral-950" />
                  </div>
                )}
              </div>
            </section>
            <aside className="flex h-fit flex-col rounded-xl border border-border bg-card p-5 lg:sticky lg:top-5">
              <div className="grid grid-cols-2 gap-3">
                <Button variant="outline"
                  className={"h-24 w-full flex-col gap-2 rounded-xl whitespace-normal " + (current.is_favourite ? "border-rose-400/60 bg-rose-500/10 hover:bg-rose-500/20" : "")}
                  disabled={Boolean(qualitySaving) || saving || Boolean(slide)}
                  aria-label="Good game" aria-pressed={current.is_favourite}
                  onClick={() => void toggleQuality(current, "favourite")}>
                  <span aria-hidden="true" className="text-3xl">❤️</span>
                </Button>
                <Button variant="outline"
                  className={"h-24 w-full flex-col gap-2 rounded-xl whitespace-normal " + (current.is_ai_slop ? "border-amber-400/60 bg-amber-500/10 hover:bg-amber-500/20" : "")}
                  disabled={Boolean(qualitySaving) || saving || Boolean(slide)}
                  aria-label="AI-slope" aria-pressed={Boolean(current.is_ai_slop)}
                  onClick={() => void toggleQuality(current, "aiSlop")}>
                  <span aria-hidden="true" className="text-3xl">💩</span>
                </Button>
              </div>
              <h2 className="mt-5 border-t border-border pt-5 text-xl font-semibold leading-snug">Does this game contain prohibited content?</h2>
              <div className="mt-5 grid grid-cols-2 gap-3">
                <Button className="aspect-square h-auto w-full flex-col gap-3 whitespace-normal rounded-xl text-base" variant="outline"
                  disabled={saving || Boolean(slide) || Boolean(qualitySaving)} onClick={() => void answer("clear")}>
                  <span aria-hidden="true" className="text-5xl">✅</span>
                  <span>All Good</span>
                </Button>
                <Button className="aspect-square h-auto w-full flex-col gap-3 whitespace-normal rounded-xl text-base" variant="outline"
                  disabled={saving || Boolean(slide) || Boolean(qualitySaving)} onClick={() => setNoteOpen(true)}>
                  <span aria-hidden="true" className="text-5xl">❗</span>
                  <span>Prohibited content</span>
                </Button>
              </div>
              <div className="mt-6 border-t border-border pt-4">
                <Button className="w-full justify-start text-muted-foreground" variant="ghost" disabled={saving || Boolean(slide) || Boolean(qualitySaving)} onClick={() => void answer("unavailable")}>
                  <XCircle className="mr-3 h-4 w-4" /> Not loading
                </Button>
              </div>
              {saving && <p className="mt-3 text-sm text-muted-foreground">Saving decision…</p>}
            </aside>
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-border p-12 text-center text-muted-foreground">
            {loading || syncing ? "Loading review queue…" : "No games waiting for review."}
          </div>
        )
      ) : (
        <section>
          <div className="mb-5 flex flex-wrap items-center gap-2">
            {historyFilters.map(filter => (
              <button key={filter.id} type="button" disabled={Boolean(qualitySaving)} onClick={() => { setHistoryStatus(filter.id); setPage(1); }}
                className={"rounded-md border border-border px-3 py-2 text-sm " + (historyStatus === filter.id ? "bg-muted" : "text-muted-foreground hover:bg-muted")}>
                {filter.label}
              </button>
            ))}
          </div>
          <form onSubmit={event => { event.preventDefault(); setPage(1); setQuery(search.trim()); }} className="mb-5 flex gap-2">
            <div className="relative max-w-sm flex-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search games" className="pl-9" />
            </div>
            <Button type="submit" variant="outline">Search</Button>
          </form>
          <p className="mb-3 text-sm text-muted-foreground">{loading ? "Loading…" : total + (total === 1 ? " game" : " games")}</p>
          {!loading && games.length === 0 && <div className="rounded-xl border border-dashed border-border p-10 text-center text-muted-foreground">No games found.</div>}
          <div className="divide-y divide-border rounded-xl border border-border bg-card">
            {games.map(game => (
              <div key={game.id} className="grid gap-2 p-4 sm:grid-cols-[minmax(0,1fr)_auto]">
                <div>
                  <p className="font-medium">{game.title}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Reviewed {game.reviewed_at ? formatDate(game.reviewed_at) : "—"} · Added to queue {formatDate(game.first_seen_at)}
                  </p>
                  {(historyStatus === "favourites" || historyStatus === "ai-slope") && <p className="mt-1 text-xs text-muted-foreground">
                    Decision: {game.status === "clear" ? "No prohibited content" : game.status === "flagged" ? "Flagged" : "Not loading"}
                  </p>}
                  {game.reason && <p className="mt-2 text-sm">{game.reason}</p>}
                </div>
                <div className="flex items-center gap-2 sm:justify-end">
                  <Button variant="ghost" size="icon" disabled={Boolean(qualitySaving)}
                    aria-label={game.is_favourite ? `Remove ${game.title} from good games` : `Add ${game.title} to good games`}
                    aria-pressed={game.is_favourite} onClick={() => void toggleQuality(game, "favourite")}>
                    <Heart className={game.is_favourite ? (theme === "dark" ? "fill-current text-rose-400" : "fill-current text-rose-600") : "text-muted-foreground"} />
                  </Button>
                  <Button variant="ghost" size="icon" disabled={Boolean(qualitySaving)}
                    aria-label={game.is_ai_slop ? `Remove ${game.title} from AI-slope` : `Add ${game.title} to AI-slope`}
                    aria-pressed={Boolean(game.is_ai_slop)} onClick={() => void toggleQuality(game, "aiSlop")}
                    className={game.is_ai_slop ? "bg-amber-500/10 hover:bg-amber-500/20" : ""}>
                    <span aria-hidden="true" className="text-xl">💩</span>
                  </Button>
                  <span className="text-xs text-muted-foreground">ID {game.id}</span>
                </div>
              </div>
            ))}
          </div>
          {total > 30 && <div className="mt-6 flex items-center justify-center gap-3">
            <Button variant="outline" disabled={page === 1 || loading} onClick={() => setPage(page - 1)}>Previous</Button>
            <span className="text-sm text-muted-foreground">{page} / {Math.ceil(total / 30)}</span>
            <Button variant="outline" disabled={page >= Math.ceil(total / 30) || loading} onClick={() => setPage(page + 1)}>Next</Button>
          </div>}
        </section>
      )}
      <dialog ref={noteDialog} aria-labelledby="assessor-note-title"
        onClose={() => { setNoteOpen(false); setNote(""); }}
        className="w-[calc(100%-2rem)] max-w-lg rounded-xl border border-border bg-card p-6 text-foreground shadow-2xl backdrop:bg-black/60">
        <form onSubmit={event => {
          event.preventDefault();
          const reviewNote = note;
          setNoteOpen(false);
          void answer("flagged", reviewNote);
        }}>
          <h2 id="assessor-note-title" className="text-xl font-semibold">Prohibited content</h2>
          <p className="mt-2 text-sm text-muted-foreground">Add a note about the content if useful.</p>
          <label htmlFor="assessor-note" className="mt-5 block text-sm font-medium">Note (optional)</label>
          <textarea id="assessor-note" value={note} onChange={event => setNote(event.target.value)}
            maxLength={2000} rows={4} autoFocus placeholder="Describe what you found"
            className="mt-2 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
          {error && <p role="alert" className={"mt-3 text-sm " + errorColor}>{error}</p>}
          <div className="mt-5 flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setNoteOpen(false)}>Cancel</Button>
            <Button type="submit" className="bg-blue-700 text-white hover:bg-blue-600">Save and continue</Button>
          </div>
        </form>
      </dialog>
    </main>
  );
}
