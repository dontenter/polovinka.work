import "server-only";

export type AssessorStatus = "pending" | "clear" | "flagged" | "unavailable";
export type AssessorListStatus = AssessorStatus | "favourites" | "ai-slope";
export type AssessorGame = {
  id: string;
  title: string;
  published_at: string;
  game_url: string;
  launch_url: string | null;
  cover_url: string | null;
  first_seen_at: string;
  status: AssessorStatus;
  reason: string | null;
  reviewed_at: string | null;
  is_favourite: boolean;
  is_ai_slop: boolean;
};
export type ImportedGame = Pick<AssessorGame, "id" | "title" | "published_at" | "game_url" | "launch_url" | "cover_url">;
export type SyncState = { id: 1; newest_id: string | null; backfill_cursor: string | null; backfill_done: boolean; updated_at: string };
export type SyncClaim = { claimedAt: string; previousUpdatedAt: string };
const SYNC_INTERVAL_MS = 5 * 60 * 1000;

function credentials() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase is not configured");
  return { url: url.replace(/\/$/, ""), key };
}

async function db(table: string, query = "", init: RequestInit = {}): Promise<Response> {
  const { url, key } = credentials();
  const headers: Record<string, string> = {
    apikey: key,
    "Content-Type": "application/json",
    Prefer: "return=minimal",
  };
  if (!key.startsWith("sb_secret_")) headers.Authorization = `Bearer ${key}`;
  const response = await fetch(`${url}/rest/v1/${table}${query}`, {
    ...init,
    headers: { ...headers, ...init.headers },
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`Assessor database request failed (${response.status}): ${await response.text()}`);
  return response;
}

export async function listGames(status: AssessorListStatus, search: string, page: number) {
  const params = new URLSearchParams({ select: "*", status: (status === "favourites" || status === "ai-slope") ? "neq.pending" : `eq.${status}`, order: status === "pending" ? "published_at.asc,id.asc" : "reviewed_at.desc", limit: "30", offset: String((page - 1) * 30) });
  if (status === "favourites") params.set("is_favourite", "eq.true");
  if (status === "ai-slope") params.set("is_ai_slop", "eq.true");
  if (search) params.set("title", `ilike.*${search.replace(/[*,()]/g, "").slice(0, 100)}*`);
  const response = await db("assessor_games", `?${params}`, { headers: { Prefer: "count=exact" } });
  const games: AssessorGame[] = await response.json();
  const range = response.headers.get("content-range") ?? "";
  const total = Number(range.split("/")[1]) || games.length;
  return { games, total };
}

export type IntakeGame = ImportedGame & { application_id: string };

export async function assertAssessorIntakeReady(): Promise<void> {
  const rows: { initialized_at: string | null }[] = await (await db("assessor_intake_policy", "?id=eq.1&select=initialized_at")).json();
  if (!rows[0]?.initialized_at) throw new Error("Assessor intake baseline is not initialized");
}

export async function getUnseenGameIds(ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const params = new URLSearchParams({ select: "game_id", game_id: `in.(${ids.join(",")})`, seen: "eq.true" });
  const rows: { game_id: string }[] = await (await db("assessor_intake_games", `?${params}`)).json();
  const known = new Set(rows.map(row => row.game_id));
  return ids.filter(id => !known.has(id));
}

export async function ingestNewGames(games: IntakeGame[]): Promise<number> {
  if (!games.length) return 0;
  return (await db("rpc/assessor_ingest_new_games", "", {
    method: "POST", body: JSON.stringify({ p_games: games }),
  })).json();
}

export async function hasPreviouslyImportedGame(ids: string[], before: string): Promise<boolean> {
  if (!ids.length) return false;
  const params = new URLSearchParams({ select: "id", id: `in.(${ids.join(",")})`, first_seen_at: `lte.${before}`, limit: "1" });
  const rows: Pick<AssessorGame, "id">[] = await (await db("assessor_games", `?${params}`)).json();
  return rows.length > 0;
}

export async function getGame(id: string): Promise<AssessorGame | null> {
  const rows: AssessorGame[] = await (await db("assessor_games", `?id=eq.${id}&select=*&limit=1`)).json();
  return rows[0] ?? null;
}

async function updateGame(id: string, update: Partial<AssessorGame>): Promise<boolean> {
  const response = await db("assessor_games", `?id=eq.${id}&select=id`, {
    method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify(update),
  });
  const rows: Pick<AssessorGame, "id">[] = await response.json();
  return rows.length > 0;
}

export async function reviewGame(id: string, status: AssessorStatus, reason: string): Promise<boolean> {
  return updateGame(id, { status, reason: reason || null, reviewed_at: status === "pending" ? null : new Date().toISOString() });
}

export async function setGameQuality(id: string, kind: "favourite" | "aiSlop", selected: boolean): Promise<boolean> {
  const update = kind === "favourite"
    ? { is_favourite: selected, ...(selected ? { is_ai_slop: false } : {}) }
    : { is_ai_slop: selected, ...(selected ? { is_favourite: false } : {}) };
  return updateGame(id, update);
}

export async function getSyncState(): Promise<SyncState | null> {
  const rows: SyncState[] = await (await db("assessor_sync_state", "?id=eq.1&select=*&limit=1")).json();
  return rows[0] ?? null;
}

export async function claimAssessorSync(): Promise<{ claim: SyncClaim | null; nextCheckAt: string | null }> {
  await db("assessor_sync_state", "?on_conflict=id", {
    method: "POST",
    headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
    body: JSON.stringify({ id: 1, newest_id: null, backfill_cursor: null, backfill_done: false, updated_at: "1970-01-01T00:00:00.000Z" }),
  });
  const state = await getSyncState();
  if (!state) throw new Error("Assessor sync state is unavailable");
  const nextCheck = Date.parse(state.updated_at) + SYNC_INTERVAL_MS;
  if (Number.isFinite(nextCheck) && nextCheck > Date.now()) {
    return { claim: null, nextCheckAt: new Date(nextCheck).toISOString() };
  }
  const claimedAt = new Date().toISOString();
  const rows: Pick<SyncState, "id">[] = await (await db("assessor_sync_state",
    `?id=eq.1&updated_at=eq.${encodeURIComponent(state.updated_at)}&select=id`, {
      method: "PATCH", headers: { Prefer: "return=representation" },
      body: JSON.stringify({ updated_at: claimedAt }),
    })).json();
  return rows.length
    ? { claim: { claimedAt, previousUpdatedAt: state.updated_at }, nextCheckAt: null }
    : { claim: null, nextCheckAt: null };
}

export async function saveSyncState(state: Pick<SyncState, "newest_id" | "backfill_cursor" | "backfill_done">, claimedAt: string): Promise<void> {
  const rows: Pick<SyncState, "id">[] = await (await db("assessor_sync_state",
    `?id=eq.1&updated_at=eq.${encodeURIComponent(claimedAt)}&select=id`, {
      method: "PATCH", headers: { Prefer: "return=representation" },
      body: JSON.stringify({ ...state, updated_at: new Date().toISOString() }),
    })).json();
  if (!rows.length) throw new Error("Assessor sync claim expired");
}

export async function releaseAssessorSync(claim: SyncClaim): Promise<void> {
  await db("assessor_sync_state", `?id=eq.1&updated_at=eq.${encodeURIComponent(claim.claimedAt)}`, {
    method: "PATCH", body: JSON.stringify({ updated_at: claim.previousUpdatedAt }),
  });
}

export async function insertGames(games: ImportedGame[]): Promise<number> {
  if (!games.length) return 0;
  const response = await db("assessor_games", "?on_conflict=id&select=id", {
    method: "POST",
    headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
    body: JSON.stringify(games),
  });
  const inserted: Pick<AssessorGame, "id">[] = await response.json();
  return inserted.length;
}
