import { loadEnv } from '../config/loadEnv.js';
import { loadPaths } from '../config/loadPaths.js';
import { initDatabase, getDb } from '../db/database.js';
import { getTvDetails, downloadTvBackdrop, downloadTvPoster } from '../services/tmdbTv.js';

loadEnv();
const paths = loadPaths();
initDatabase(paths);
const db = getDb();

const seriesRows = db
  .prepare('SELECT id, title, tmdb_id, poster_path, backdrop_path FROM series WHERE tmdb_id IS NOT NULL')
  .all() as Array<{
  id: number;
  title: string;
  tmdb_id: number;
  poster_path: string | null;
  backdrop_path: string | null;
}>;

for (const row of seriesRows) {
  const needsBackdrop =
    !row.backdrop_path ||
    (row.backdrop_path.startsWith('/') && !row.backdrop_path.includes('\\'));
  const needsPoster =
    !row.poster_path || (row.poster_path.startsWith('/') && !row.poster_path.includes('\\'));

  if (!needsBackdrop && !needsPoster) {
    console.log(`OK  ${row.title}`);
    continue;
  }

  const details = await getTvDetails(row.tmdb_id);
  let posterPath = row.poster_path;
  let backdropPath = row.backdrop_path;

  if (needsPoster && details.poster_path) {
    posterPath = await downloadTvPoster(details.poster_path, paths.artworkCache, `tmdb-tv-${details.id}`);
  }
  if (needsBackdrop && details.backdrop_path) {
    backdropPath = await downloadTvBackdrop(
      details.backdrop_path,
      paths.artworkCache,
      `tmdb-tv-${details.id}`,
    );
  }

  db.prepare('UPDATE series SET poster_path = ?, backdrop_path = ? WHERE id = ?').run(
    posterPath,
    backdropPath,
    row.id,
  );
  console.log(`Fixed ${row.title}`);
  console.log(`  poster: ${posterPath}`);
  console.log(`  backdrop: ${backdropPath}`);
}
