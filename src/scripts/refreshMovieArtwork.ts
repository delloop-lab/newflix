import { loadEnv } from '../config/loadEnv.js';
import { loadPaths } from '../config/loadPaths.js';
import { initDatabase } from '../db/database.js';
import { ensureMediaFolders } from '../services/ensureFolders.js';
import { importMovieFromFile } from '../services/importMovie.js';

loadEnv();
const paths = loadPaths();
initDatabase(paths);
ensureMediaFolders(paths);

const filePath =
  process.argv[2] ||
  'D:\\newflix-media\\movies\\The.January.Man.1989.720p.BluRay.x264.YIFY.mp4';

const result = await importMovieFromFile(paths, filePath);
console.log(result);
if (!result.ok) process.exit(1);
