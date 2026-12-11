import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { loadEnv } from '../config/loadEnv.js';
import { loadPaths } from '../config/loadPaths.js';
import { initDatabase } from '../db/database.js';
import { ensureMediaFolders } from '../services/ensureFolders.js';
import { isVideoFile } from '../services/filenameParse.js';
import { importMovieFromFile } from '../services/importMovie.js';

loadEnv();
const paths = loadPaths();
initDatabase(paths);
ensureMediaFolders(paths);

function listVideos(folder: string): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && isVideoFile(full)) found.push(full);
    }
  };
  walk(folder);
  return found.sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs);
}

const argPath = process.argv[2];
const videos = argPath ? [argPath] : listVideos(paths.movies);

if (!videos.length) {
  console.error(`No video files found in ${paths.movies}`);
  process.exit(1);
}

const target = videos[0];
console.log(`Importing: ${target}`);
const result = await importMovieFromFile(paths, target);
console.log(result);
if (!result.ok) process.exit(1);
