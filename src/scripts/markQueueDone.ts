import { loadEnv } from '../config/loadEnv.js';
import { loadPaths } from '../config/loadPaths.js';
import { initDatabase, getDb, logActivity } from '../db/database.js';

loadEnv();
initDatabase(loadPaths());
const db = getDb();
const result = db
  .prepare(
    `UPDATE processing_queue
     SET status = 'done', updated_at = datetime('now')
     WHERE source_path LIKE ?`,
  )
  .run('%Galway Bay%');
logActivity('info', 'queue', `Marked ${result.changes} Galway Bay queue item(s) done after import`);
console.log(`Updated ${result.changes} queue row(s)`);
