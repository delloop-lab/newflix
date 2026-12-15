const VIDEO_EXTENSIONS = ['.mkv', '.mp4', '.avi', '.m4v', '.mov', '.wmv', '.ts', '.m2ts'];

const JUNK_TOKENS = [
  '720p',
  '1080p',
  '2160p',
  '480p',
  'bluray',
  'blu-ray',
  'bdrip',
  'brrip',
  'dvdrip',
  'webrip',
  'web-dl',
  'webdl',
  'web',
  'hdtv',
  'hdrip',
  'x264',
  'x265',
  'h264',
  'h265',
  'hevc',
  'aac',
  'dts',
  'atmos',
  'ddp5',
  'nf',
  'amzn',
  'yify',
  'rarbg',
  'proper',
  'repack',
  'extended',
  'directors',
  'cut',
  'remux',
  'multi',
  'subs',
  'dubbed',
  'remastered',
  'imax',
  'unrated',
  'uncut',
];

/**
 * Release tags that never appear inside a real title. Everything from the first
 * one onwards is dropped (e.g. "White.Christmas.BluRay.1080p.x264.5.1.Judas").
 */
const RELEASE_TAG_TOKENS = new Set([
  '480p',
  '576p',
  '720p',
  '1080p',
  '2160p',
  'bluray',
  'blu-ray',
  'bdrip',
  'brrip',
  'dvdrip',
  'dvdscr',
  'webrip',
  'web-dl',
  'webdl',
  'hdtv',
  'hdrip',
  'hdcam',
  'x264',
  'x265',
  'h264',
  'h265',
  'hevc',
  'xvid',
  'divx',
  'aac',
  'ac3',
  'eac3',
  'dts',
  'ddp5',
  'dd5',
  'atmos',
  '10bit',
  'yify',
  'rarbg',
  'etrg',
]);

const YEAR_PATTERN = /(?:^|[.\s_\-(\[\]])((?:19|20)\d{2})(?=[.\s_\-)\[\]]|$)/g;

const GENERIC_PARENT_FOLDERS = new Set([
  'incoming',
  'completed',
  'downloads',
  'download',
  'movies',
  'movie',
  'tv',
  'videos',
  'media',
]);

export type ParsedFilename = {
  rawName: string;
  title: string;
  year: number | null;
};

const IGNORED_EXTRA_DIRS = new Set([
  'sample',
  'samples',
  'extras',
  'extra',
  'featurettes',
  'featurette',
  'bonus',
  'trailers',
  'trailer',
  'deleted scenes',
  'behind the scenes',
  'special features',
  'interviews',
]);

export function isIgnoredSidecarOrExtra(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.browser.mp4') || lower.endsWith('.remux.mp4')) return true;

  const parts = filePath.split(/[/\\]/).filter(Boolean);
  const base = (parts[parts.length - 1] ?? '').toLowerCase();
  const baseNoExt = base.replace(/\.[^.]+$/i, '');

  // Skip videos inside Sample/, Extras/, Featurettes/, Trailers/, Bonus/ subfolders
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (IGNORED_EXTRA_DIRS.has(parts[i].toLowerCase())) return true;
  }

  // Skip standalone or trailing sample/trailer/promo clips (e.g. "sample.mkv", "Movie-sample.mkv", "Movie.trailer.mp4")
  // Never match words inside real movie titles like "Trailer Park Boys (2006).mkv".
  if (/^(sample|trailer|featurette|rarbg\.com|etrg)(?:[\s._-]*\d+)?$/i.test(baseNoExt)) return true;
  if (/[\s._-](sample|trailer|featurette|rarbg\.com)(?:[\s._-]*\d+)?$/i.test(baseNoExt)) {
    return true;
  }

  return false;
}

export function isVideoFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  if (isIgnoredSidecarOrExtra(filePath)) return false;
  return VIDEO_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** Drops a trailing "(…" / "[…" that was opened but not closed, e.g. "Four for Texas (Western Comedy ". */
function cutUnclosedBracket(value: string): string {
  const open = Math.max(value.lastIndexOf('('), value.lastIndexOf('['));
  if (open <= 0) return value;
  const tail = value.slice(open);
  if (tail.includes(')') || tail.includes(']')) return value;
  const head = value.slice(0, open);
  return head.trim() ? head : value;
}

function parseRawName(raw: string): { title: string; year: number | null } {
  // First year with a real title in front of it ("1917.2019…" → title "1917", year 2019).
  let year: number | null = null;
  let titlePart = raw;
  for (const match of raw.matchAll(YEAR_PATTERN)) {
    const before = raw.slice(0, match.index ?? 0);
    if (!before.replace(/[.\s_\-(\[\]]+/g, '')) continue;
    year = Number(match[1]);
    titlePart = cutUnclosedBracket(before);
    break;
  }

  // Keep common abbreviation periods (Dr. No, Mr. Smith) so TMDB can match them.
  // Tokens must avoid `.` / `_` because those are normalized to spaces next.
  const abbrevSlots: string[] = [];
  titlePart = titlePart.replace(/\b(Dr|Mr|Mrs|Ms|St|Jr|Sr)\./gi, (match) => {
    const token = `§ABBREV${abbrevSlots.length}§`;
    abbrevSlots.push(match);
    return token;
  });

  titlePart = titlePart
    .replace(/[._]+/g, ' ')
    .replace(/[\[\](){}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  for (let i = 0; i < abbrevSlots.length; i += 1) {
    titlePart = titlePart.replace(`§ABBREV${i}§`, abbrevSlots[i]);
  }

  let words = titlePart.split(' ').filter((word) => word.length > 0);
  const firstTag = words.findIndex((word) => RELEASE_TAG_TOKENS.has(word.toLowerCase()));
  if (firstTag > 0) words = words.slice(0, firstTag);
  words = words.filter((word) => !JUNK_TOKENS.includes(word.toLowerCase()));

  return { title: words.join(' ').trim() || raw, year };
}

export function parseMovieFilename(filePath: string): ParsedFilename {
  const parts = filePath.split(/[/\\]/).filter(Boolean);
  const base = parts[parts.length - 1] ?? filePath;
  const parent = parts.length >= 2 ? parts[parts.length - 2] : '';
  const withoutExt = base.replace(/\.[^.]+$/i, '');
  const rawName = withoutExt;

  let cleanedFile = withoutExt;

  // Scene releases often name the video "<group>-<movie.title>.2026..." inside "<Movie.Title>.2026...-<GROUP>"
  // Strip leading "<group>-" when it matches the parent folder's "-<GROUP>" tag.
  const parentGroupMatch = parent.match(/-([a-z0-9]{2,15})$/i);
  if (parentGroupMatch) {
    const group = parentGroupMatch[1];
    const prefixRe = new RegExp(`^${group}[-_.]`, 'i');
    if (prefixRe.test(cleanedFile)) {
      cleanedFile = cleanedFile.replace(prefixRe, '');
    }
  } else {
    // Also handle common scene prefixes like "veto-movie.name.2026..." even without a parent folder
    const leadingPrefix = cleanedFile.match(/^([a-z0-9]{2,12})-([a-z0-9]+\.[a-z0-9]+)/i);
    if (leadingPrefix && cleanedFile === cleanedFile.toLowerCase()) {
      cleanedFile = cleanedFile.slice(leadingPrefix[1].length + 1);
    }
  }

  const fromFile = parseRawName(cleanedFile);

  // If the parent folder is a release folder (e.g. "Semolina.Pilchard.2026.BDRip.x264-VETO")
  // and matches the cleaned filename (or gives proper capitalization / year), prefer it.
  if (parent && !GENERIC_PARENT_FOLDERS.has(parent.toLowerCase())) {
    const fromParent = parseRawName(parent);
    if (
      fromParent.title &&
      (fromParent.title.toLowerCase() === fromFile.title.toLowerCase() ||
        (!fromFile.year && fromParent.year))
    ) {
      return {
        rawName,
        title: fromParent.title,
        year: fromFile.year ?? fromParent.year,
      };
    }
  }

  return { rawName, title: fromFile.title, year: fromFile.year };
}
