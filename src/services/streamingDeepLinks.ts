import { resolveWatchRegionCode, resolveWatchRegionCodeSync } from './holidays.js';

export type StreamingProviderKey = 'netflix' | 'prime' | 'apple' | 'disney' | 'max';

const JUSTWATCH_GRAPHQL = 'https://apis.justwatch.com/graphql';
const DEEP_LINK_TTL_MS = 12 * 60 * 60 * 1000;
const deepLinkCache = new Map<string, { expiresAt: number; deepLink: string | null }>();

/** JustWatch package short names → our provider keys. */
const PROVIDER_SHORT: Record<StreamingProviderKey, string[]> = {
  netflix: ['nfx'],
  prime: ['amp', 'prv', 'amz'],
  disney: ['dnp'],
  apple: ['atp', 'atu'],
  max: ['mxx', 'hbm'],
};

/** TMDB watch-provider ids commonly used for these services (fallback match). */
const PROVIDER_TMDB_IDS: Record<StreamingProviderKey, number[]> = {
  netflix: [8],
  prime: [9, 119],
  disney: [337],
  apple: [350],
  max: [1899, 384],
};

const SEARCH_QUERY = `
query($country: Country!, $language: Language!, $first: Int!, $filter: TitleFilter) {
  popularTitles(country: $country, first: $first, filter: $filter) {
    edges {
      node {
        objectType
        content(country: $country, language: $language) {
          title
          originalReleaseYear
        }
        offers(country: $country, platform: WEB) {
          monetizationType
          standardWebURL
          package {
            packageId
            shortName
          }
        }
      }
    }
  }
}`;

type JwOffer = {
  monetizationType?: string;
  standardWebURL?: string;
  package?: { packageId?: number; shortName?: string };
};

type JwNode = {
  objectType?: string;
  content?: { title?: string; originalReleaseYear?: number };
  offers?: JwOffer[];
};

function languageForRegion(region: string): string {
  const code = String(region || 'US').toUpperCase();
  if (code === 'PT' || code === 'BR') return 'pt';
  if (code === 'DE' || code === 'AT' || code === 'CH') return 'de';
  if (code === 'FR' || code === 'BE') return 'fr';
  if (code === 'ES' || code === 'MX') return 'es';
  if (code === 'IT') return 'it';
  if (code === 'NL') return 'nl';
  return 'en';
}

function normalizeTitle(value: string): string {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function pickBestNode(nodes: JwNode[], title: string, year: number | null): JwNode | null {
  const want = normalizeTitle(title);
  if (!want) return null;
  let best: JwNode | null = null;
  let bestScore = -1;
  for (const node of nodes) {
    if (String(node.objectType || '').toUpperCase() !== 'MOVIE') continue;
    const got = normalizeTitle(String(node.content?.title || ''));
    if (!got) continue;
    let score = 0;
    if (got === want) score += 100;
    else if (got.includes(want) || want.includes(got)) score += 40;
    else continue;
    if (year && node.content?.originalReleaseYear === year) score += 30;
    if (score > bestScore) {
      bestScore = score;
      best = node;
    }
  }
  return best;
}

function offerMatchesProvider(offer: JwOffer, provider: StreamingProviderKey): boolean {
  const short = String(offer.package?.shortName || '').toLowerCase();
  if (PROVIDER_SHORT[provider].some((alias) => short === alias || short.startsWith(`${alias}.`))) {
    return true;
  }
  const pkgId = Number(offer.package?.packageId);
  return Number.isFinite(pkgId) && PROVIDER_TMDB_IDS[provider].includes(pkgId);
}

function netflixIdFromUrl(url: string): string | null {
  const m =
    url.match(/netflix\.com\/(?:title|watch)\/(\d+)/i) ||
    url.match(/[?&](?:movieid|titleid|video(?:id)?)=(\d+)/i);
  return m?.[1] || null;
}

function amazonPlayDeepLink(url: string): string | null {
  const gti = url.match(/[?&]gti=([^&]+)/i)?.[1];
  if (gti) {
    const id = decodeURIComponent(gti);
    // Fire TV Prime Video accepts aiv:// watch with Amazon GTI.
    return `aiv://aiv/watch?gti=${encodeURIComponent(id)}`;
  }
  const asin =
    url.match(/[?&]asin=([A-Z0-9]{8,14})/i)?.[1] ||
    url.match(/\/(?:gp\/product|dp|gp\/video\/detail)\/([A-Z0-9]{8,14})/i)?.[1] ||
    url.match(/\/detail\/([A-Z0-9]{8,14})/i)?.[1];
  if (asin) return `aiv://aiv/watch?asin=${asin.toUpperCase()}`;
  return null;
}

function deepLinkFromOffer(provider: StreamingProviderKey, offer: JwOffer): string | null {
  const web = String(offer.standardWebURL || '').trim();
  if (!web) return null;
  if (provider === 'netflix') {
    const id = netflixIdFromUrl(web);
    return id ? `https://www.netflix.com/watch/${id}` : null;
  }
  if (provider === 'prime') {
    return amazonPlayDeepLink(web);
  }
  return web.startsWith('http') ? web : null;
}

async function searchJustWatchGraphQL(
  country: string,
  language: string,
  title: string,
): Promise<JwNode[]> {
  const res = await fetch(JUSTWATCH_GRAPHQL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'PicSeeTV/1.0',
    },
    body: JSON.stringify({
      query: SEARCH_QUERY,
      variables: {
        country: country.toUpperCase(),
        language,
        first: 8,
        filter: {
          searchQuery: title,
          objectTypes: ['MOVIE'],
        },
      },
    }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) return [];
  const json = (await res.json()) as {
    data?: { popularTitles?: { edges?: Array<{ node?: JwNode }> } };
  };
  return (json.data?.popularTitles?.edges || [])
    .map((edge) => edge.node)
    .filter((node): node is JwNode => Boolean(node));
}

/**
 * Resolve a Fire-TV-safe deep link that opens the title inside Netflix / Prime / etc.
 * Returns null when no provider content id is known — caller should launch the app only.
 */
export async function resolveStreamingDeepLink(options: {
  provider: StreamingProviderKey | string;
  title: string;
  year?: number | null;
  tmdbId?: number | null;
  region?: string | null;
}): Promise<{ deepLink: string | null; region: string }> {
  const provider = String(options.provider || '').toLowerCase() as StreamingProviderKey;
  const title = String(options.title || '').trim();
  const year =
    options.year != null && Number.isFinite(Number(options.year)) ? Number(options.year) : null;

  let region = String(options.region || '').toUpperCase();
  if (!region) {
    region = resolveWatchRegionCodeSync();
    try {
      region = await Promise.race([
        resolveWatchRegionCode(),
        new Promise<string>((resolve) => setTimeout(() => resolve(region), 1200)),
      ]);
    } catch {
      /* keep sync */
    }
  }

  if (!title || !PROVIDER_SHORT[provider]) return { deepLink: null, region };

  const cacheKey = `${provider}:${region}:${options.tmdbId || 0}:${normalizeTitle(title)}:${year || ''}`;
  const cached = deepLinkCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { deepLink: cached.deepLink, region };
  }

  try {
    const regionsToTry = region === 'US' ? ['US'] : [region, 'US'];
    let deepLink: string | null = null;

    for (const tryRegion of regionsToTry) {
      const language = languageForRegion(tryRegion);
      const nodes = await searchJustWatchGraphQL(tryRegion, language, title);
      const match = pickBestNode(nodes, title, year) || nodes.find((n) => n.objectType === 'MOVIE') || null;
      if (!match) continue;

      const offers = (match.offers || []).filter((offer) => offerMatchesProvider(offer, provider));
      // Prefer flatrate/subscription style offers when monetization is present.
      const ranked = [...offers].sort((a, b) => {
        const rank = (m?: string) => {
          const v = String(m || '').toUpperCase();
          if (v === 'FLATRATE' || v === 'FREE') return 0;
          if (v === 'RENT' || v === 'BUY') return 1;
          return 2;
        };
        return rank(a.monetizationType) - rank(b.monetizationType);
      });

      for (const offer of ranked) {
        deepLink = deepLinkFromOffer(provider, offer);
        if (deepLink) break;
      }
      if (deepLink) break;
    }

    deepLinkCache.set(cacheKey, { expiresAt: Date.now() + DEEP_LINK_TTL_MS, deepLink });
    return { deepLink, region };
  } catch {
    deepLinkCache.set(cacheKey, {
      expiresAt: Date.now() + Math.min(DEEP_LINK_TTL_MS, 30 * 60 * 1000),
      deepLink: null,
    });
    return { deepLink: null, region };
  }
}
