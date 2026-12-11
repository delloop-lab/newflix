export type ParsedEpisode = {
  rawName: string;
  showTitle: string;
  season: number;
  episode: number;
  episodeTitle: string | null;
  year: number | null;
};

const JUNK = new Set([
  '720p',
  '1080p',
  '2160p',
  '480p',
  'web',
  'webrip',
  'web-dl',
  'webdl',
  'hdtv',
  'bluray',
  'x264',
  'x265',
  'h264',
  'h265',
  'hevc',
  'aac',
  'dts',
  'jff',
  'proper',
  'repack',
]);

function cleanTitle(value: string): string {
  return value
    .replace(/[._]+/g, ' ')
    .replace(/[\[\](){}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseEpisodeFilename(filePath: string): ParsedEpisode | null {
  const base = filePath.split(/[/\\]/).pop() ?? filePath;
  const withoutExt = base.replace(/\.[^.]+$/i, '');
  const rawName = withoutExt;

  const match = withoutExt.match(/^(.*?)[.\s_-]+S(\d{1,2})E(\d{1,3})(?:[.\s_-]+(.+))?$/i);
  if (!match) return null;

  let showTitle = cleanTitle(match[1] ?? '');
  const season = Number(match[2]);
  const episode = Number(match[3]);
  let rest = match[4] ? cleanTitle(match[4]) : '';

  const yearMatch = showTitle.match(/^(.*?)[.\s_-]*(19|20)\d{2}$/);
  let year: number | null = null;
  if (yearMatch) {
    showTitle = cleanTitle(yearMatch[1] ?? showTitle);
    year = Number(yearMatch[0].match(/(19|20)\d{2}/)?.[0] ?? null);
  }

  if (rest) {
    const tokens = rest
      .split(' ')
      .filter((token) => {
        const lower = token.toLowerCase();
        if (JUNK.has(lower)) return false;
        if (/^(h264|h265|x264|x265|hevc|aac|dts|jff)([- ].*)?$/i.test(token)) return false;
        if (/^[A-Z0-9]{2,6}$/i.test(token) && token === token.toUpperCase()) return false;
        return true;
      });
    rest = tokens.join(' ').trim();
  }

  return {
    rawName,
    showTitle,
    season,
    episode,
    episodeTitle: rest || null,
    year,
  };
}
