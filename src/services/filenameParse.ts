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
];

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

export function isVideoFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return VIDEO_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function parseRawName(raw: string): { title: string; year: number | null } {
  const yearMatch = raw.match(/(?:^|[.\s_\-(])((?:19|20)\d{2})(?:[.\s_\-)]|$)/);
  const year = yearMatch ? Number(yearMatch[1]) : null;

  let titlePart = raw;
  if (yearMatch && yearMatch.index != null) {
    titlePart = raw.slice(0, yearMatch.index);
  }

  titlePart = titlePart
    .replace(/[._]+/g, ' ')
    .replace(/[\[\](){}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const words = titlePart
    .split(' ')
    .filter((word) => word.length > 0)
    .filter((word) => !JUNK_TOKENS.includes(word.toLowerCase()));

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
