import { unlinkSync, existsSync } from 'node:fs';
import { loadEnv } from '../config/loadEnv.js';
import { loadPaths } from '../config/loadPaths.js';
import { initDatabase, getDb, logActivity } from './database.js';

loadEnv();
const paths = loadPaths();
initDatabase(paths);
const db = getDb();

const demoPosters = [
  'D:\\newflix-media\\library-artwork\\poster-grid-runner.svg',
  'D:\\newflix-media\\library-artwork\\poster-harbor-lights.svg',
  'D:\\newflix-media\\library-artwork\\poster-paper-aeroplanes.svg',
  'D:\\newflix-media\\library-artwork\\poster-midnight-circuit.svg',
];

const before = db.prepare('SELECT id, title, year FROM movies ORDER BY id').all();
console.log('Before:', before);

const result = db
  .prepare(
    `DELETE FROM movies
     WHERE notes = 'Synthetic demo movie for UI preview'
        OR title IN ('The Grid Runner', 'Harbor Lights', 'Paper Aeroplanes', 'Midnight Circuit')`,
  )
  .run();

for (const poster of demoPosters) {
  if (existsSync(poster)) {
    unlinkSync(poster);
    console.log('Removed poster', poster);
  }
}

const after = db.prepare('SELECT id, title, year FROM movies ORDER BY id').all();
console.log(`Deleted ${result.changes} demo movie(s).`);
console.log('After:', after);
logActivity('info', 'demo', `Removed ${result.changes} synthetic demo movies`);
