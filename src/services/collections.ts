import { getDb, logActivity } from '../db/database.js';
import { getMovieDetails } from './tmdb.js';

export type CollectionBackfillState = {
  running: boolean;
  total: number;
  processed: number;
  matchedCollections: number;
  standalone: number;
  failed: number;
  startedAt: string | null;
  finishedAt: string | null;
  lastError: string | null;
};

const state: CollectionBackfillState = {
  running: false,
  total: 0,
  processed: 0,
  matchedCollections: 0,
  standalone: 0,
  failed: 0,
  startedAt: null,
  finishedAt: null,
  lastError: null,
};

export function getCollectionBackfillStatus(): CollectionBackfillState & {
  collectionsInLibrary: number;
  moviesInCollections: number;
  uncheckedMovies: number;
} {
  const db = getDb();
  const stats = db
    .prepare(
      `SELECT
         COUNT(DISTINCT CASE WHEN collection_id > 0 THEN collection_id END) AS collections_count,
         SUM(CASE WHEN collection_id > 0 THEN 1 ELSE 0 END) AS movies_in_collections,
         SUM(CASE WHEN tmdb_id IS NOT NULL AND collection_id IS NULL THEN 1 ELSE 0 END) AS unchecked_movies
       FROM movies`,
    )
    .get() as {
    collections_count: number | null;
    movies_in_collections: number | null;
    unchecked_movies: number | null;
  };
  return {
    ...state,
    collectionsInLibrary: stats?.collections_count ?? 0,
    moviesInCollections: stats?.movies_in_collections ?? 0,
    uncheckedMovies: stats?.unchecked_movies ?? 0,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runBackfillWorker(forceAll: boolean): Promise<void> {
  const db = getDb();
  const rows = (
    forceAll
      ? db
          .prepare('SELECT id, title, tmdb_id FROM movies WHERE tmdb_id IS NOT NULL ORDER BY id ASC')
          .all()
      : db
          .prepare(
            'SELECT id, title, tmdb_id FROM movies WHERE tmdb_id IS NOT NULL AND collection_id IS NULL ORDER BY id ASC',
          )
          .all()
  ) as Array<{ id: number; title: string; tmdb_id: number }>;

  state.total = rows.length;
  state.processed = 0;
  state.matchedCollections = 0;
  state.standalone = 0;
  state.failed = 0;
  state.lastError = null;
  state.startedAt = new Date().toISOString();
  state.finishedAt = null;

  const updateStmt = db.prepare(
    'UPDATE movies SET collection_id = ?, collection_name = ? WHERE id = ?',
  );

  let idx = 0;
  const CONCURRENCY = 5;

  const workers = Array.from({ length: Math.min(CONCURRENCY, Math.max(1, rows.length)) }, async () => {
    while (idx < rows.length) {
      const row = rows[idx];
      idx += 1;
      if (!row) break;

      let attempt = 0;
      let done = false;
      while (!done && attempt < 3) {
        attempt += 1;
        try {
          const details = await getMovieDetails(row.tmdb_id);
          const col = details.belongs_to_collection;
          if (col && col.id && col.name) {
            updateStmt.run(col.id, col.name, row.id);
            state.matchedCollections += 1;
          } else {
            // Mark 0 so we don't re-query standalone movies on future runs
            updateStmt.run(0, null, row.id);
            state.standalone += 1;
          }
          done = true;
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          if (msg.includes('(429)') && attempt < 3) {
            await sleep(900 * attempt);
            continue;
          }
          state.failed += 1;
          state.lastError = msg;
          done = true;
        }
      }

      state.processed += 1;
      // Gentle pacing (~20–25 req/s well within TMDB limits)
      await sleep(60);
    }
  });

  await Promise.all(workers);

  state.running = false;
  state.finishedAt = new Date().toISOString();
  logActivity(
    'info',
    'collections_synced',
    `Synced TMDB collections: ${state.matchedCollections} movies grouped into franchises (${state.standalone} standalone, ${state.failed} failed).`,
  );
}

export function startCollectionBackfill(forceAll = false): {
  started: boolean;
  status: ReturnType<typeof getCollectionBackfillStatus>;
} {
  if (state.running) {
    return { started: false, status: getCollectionBackfillStatus() };
  }
  state.running = true;
  void runBackfillWorker(forceAll).catch((error) => {
    state.running = false;
    state.finishedAt = new Date().toISOString();
    state.lastError = error instanceof Error ? error.message : String(error);
  });
  return { started: true, status: getCollectionBackfillStatus() };
}
