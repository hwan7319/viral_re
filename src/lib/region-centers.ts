import { geocodePublicAddress } from '@/lib/geocoding';

export type RegionCenter = {
  location: string;
  latitude: number;
  longitude: number;
  address: string;
};

type CachedRegionCenter = Omit<RegionCenter, 'location'> & { expiresAt: number };

const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_LOCATIONS = 80;
const regionCache = new Map<string, CachedRegionCenter>();
const invalidCache = new Map<string, number>();

const cleanLocation = (value: string) => value.replace(/[\[\]()]/g, ' ').replace(/\s+/g, ' ').trim();
const districtStem = (value: string) => value.replace(/(특별자치시|특별자치도|광역시|특별시|자치도|도|시|구|군)$/, '');

/**
 * A campaign's list data often has a district only (for example "부산 해운대").
 * Resolve that administrative region separately from a verified street address.
 * The returned result is explicitly an approximate regional centre, never a
 * campaign's store coordinate.
 */
export function preferredRegionQuery(location: string, preferredLocations: string[] = []): string | null {
  const cleaned = cleanLocation(location);
  if (!cleaned || /전국|온라인|배송|택배/.test(cleaned)) return null;

  // Some sources use short Jeju labels where "제주" means Jeju City, not
  // the province. Normalise only the unambiguous administrative aliases;
  // brand names such as "제주농장" deliberately remain unresolved.
  if (/^제주시$/.test(cleaned) || /^제주\s+제주(?:시)?$/.test(cleaned)) return '제주 제주시';
  if (/^제주(?:도)?$/.test(cleaned)) return '제주특별자치도';

  // A standalone district/city is still an administrative query that the
  // geocoder can resolve (for example "강남구" or "제주시").
  if (/^[가-힣]{2,}(?:구|군|시)$/.test(cleaned)) return cleaned;

  const preferred = preferredLocations.map(cleanLocation).find(value => {
    const [sido, district] = value.split(/\s+/, 2);
    if (!sido || !district) return false;
    return cleaned.includes(districtStem(sido)) && cleaned.includes(districtStem(district));
  });
  if (preferred) return preferred;

  // The Maps geocoder handles Korean administrative labels such as
  // "부산 해운대" and turns them into "부산광역시 해운대구".
  const match = cleaned.match(/(서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주)(?:특별시|광역시|특별자치시|특별자치도|도)?(?:\s+|\/)([가-힣]{2,}(?:시|군|구|읍|면|동)?)/);
  return match ? `${match[1]} ${match[2]}` : null;
}

export async function resolveRegionCenters(locations: string[], preferredLocations: string[] = []): Promise<RegionCenter[]> {
  const now = Date.now();
  const unique = [...new Set(locations.map(cleanLocation).filter(Boolean))].slice(0, MAX_LOCATIONS);
  const results: RegionCenter[] = [];

  // Bounded sequential requests protect the Maps quota when a map includes
  // many source-specific location spellings on its first visit.
  for (const location of unique) {
    const query = preferredRegionQuery(location, preferredLocations);
    if (!query) continue;
    const cached = regionCache.get(query);
    if (cached && cached.expiresAt > now) {
      results.push({ location, latitude: cached.latitude, longitude: cached.longitude, address: cached.address });
      continue;
    }
    if ((invalidCache.get(query) || 0) > now) continue;
    try {
      const coordinate = await geocodePublicAddress(query);
      if (!coordinate) {
        invalidCache.set(query, now + CACHE_TTL_MS);
        continue;
      }
      const cachedCenter = { latitude: coordinate.latitude, longitude: coordinate.longitude, address: coordinate.address, expiresAt: now + CACHE_TTL_MS };
      regionCache.set(query, cachedCenter);
      results.push({ location, latitude: coordinate.latitude, longitude: coordinate.longitude, address: coordinate.address });
    } catch {
      // A map remains usable with verified campaign coordinates even when the
      // optional regional-centre enrichment is temporarily unavailable.
    }
  }
  return results;
}
