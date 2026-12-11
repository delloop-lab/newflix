import { loadEnv } from '../config/loadEnv.js';
import { loadPaths } from '../config/loadPaths.js';
import { initDatabase } from '../db/database.js';
import { ensureMediaFolders } from '../services/ensureFolders.js';
import { backfillLibrarySubtitles } from '../services/subtitles.js';

loadEnv();
const paths = loadPaths();
initDatabase(paths);
ensureMediaFolders(paths);

const result = await backfillLibrarySubtitles(paths);
console.log(result);
