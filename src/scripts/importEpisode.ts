import { readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { loadEnv } from '../config/loadEnv.js';
import { loadPaths } from '../config/loadPaths.js';
import { initDatabase } from '../db/database.js';
import { ensureMediaFolders } from '../services/ensureFolders.js';
import { isVideoFile } from '../services/filenameParse.js';
import { importEpisodeFromFile } from '../services/importEpisode.js';

loadEnv();
const paths = loadPaths();
initDatabase(paths);
ensureMediaFolders(paths);

function listVideos(folder: string): string[] {
  if (!existsSync(folder)) return [];
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && isVideoFile(full)) found.push(full);
    }
  };
  walk(folder);
  return found;
}

const argPath = process.argv[2];
let target = argPath;

if (!target) {
  const candidates = [
    ...listVideos(path.join(paths.mediaRoot, 'downloads', 'completed')),
    ...listVideos(path.join(paths.mediaRoot, 'downloads', 'incoming')),
    ...listVideos(paths.tv),
  ].sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  target = candidates[0];
}

if (!target) {
  console.error('No episode video found. Pass a file path or wait for the download to finish.');
  process.exit(1);
}

console.log(`Importing episode: ${target}`);
const result = await importEpisodeFromFile(paths, target, { copyIntoLibrary: true });
console.log(result);
if (!result.ok) process.exit(1);
