import { loadPaths } from '../config/loadPaths.js';
import { initDatabase, logActivity } from './database.js';
import { ensureMediaFolders } from '../services/ensureFolders.js';

const paths = loadPaths();
initDatabase(paths);
ensureMediaFolders(paths);
logActivity('info', 'system', 'Database initialised from db:init script');
console.log(`Database ready at ${paths.database}`);
