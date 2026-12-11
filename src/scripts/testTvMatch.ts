import { loadEnv } from '../config/loadEnv.js';
import { parseEpisodeFilename } from '../services/tvFilenameParse.js';
import { searchTvShows, pickBestTvMatch } from '../services/tmdbTv.js';

loadEnv();

const sample = 'D:/x/The Galway Bay Murders S01E05 720p WEB H264-JFF.mkv';
const parsed = parseEpisodeFilename(sample);
console.log('parsed', parsed);
if (!parsed) process.exit(1);

const results = await searchTvShows(parsed.showTitle, parsed.year);
const best = pickBestTvMatch(results, parsed.showTitle, parsed.year);
console.log(
  'match',
  best
    ? { id: best.id, name: best.name, date: best.first_air_date, poster: Boolean(best.poster_path) }
    : null,
);
