export type Coordinates = { latitude: number; longitude: number; address: string };

const SIDO_PATTERN = '(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주)';
const ADDRESS_LABEL = /(?:도로명\s*주소|방문\s*주소|매장\s*주소|체험\s*주소|주소)\s*[:：]\s*([^\n\r•]{4,140})/gi;

/**
 * Only return a source-published street/lot address. Region labels such as
 * "서울 강남구" are deliberately excluded: geocoding those would create a
 * misleading exact pin at a district centroid.
 */
export function extractPublicAddress(...texts: Array<string | undefined>): string | undefined {
  for (const text of texts) {
    if (!text) continue;
    ADDRESS_LABEL.lastIndex = 0;
    for (const match of text.matchAll(ADDRESS_LABEL)) {
      const value = match[1].replace(/\s+/g, ' ').replace(/(?:연락처|전화|예약|운영시간).*$/i, '').trim();
      const hasSido = new RegExp(SIDO_PATTERN).test(value);
      const hasStreetOrLot = /(?:로|길|번길|동|읍|면)\s*\d|\d{1,5}(?:-|번지)?/.test(value);
      if (hasSido && hasStreetOrLot) return value;
    }
  }
  return undefined;
}

type NaverGeocodeResponse = {
  status?: string;
  addresses?: Array<{ x?: string; y?: string; roadAddress?: string; jibunAddress?: string }>;
};

/** Server-only Maps REST call. The Maps Client Secret must never reach the browser. */
export async function geocodePublicAddress(address: string): Promise<Coordinates | null> {
  const clientId = process.env.NAVER_MAPS_CLIENT_ID || process.env.NEXT_PUBLIC_NAVER_MAPS_CLIENT_ID || '';
  const clientSecret = process.env.NAVER_MAPS_CLIENT_SECRET || '';
  if (!clientId || !clientSecret) throw new Error('NAVER_MAPS_GEOCODING_NOT_CONFIGURED');

  const url = new URL('https://maps.apigw.ntruss.com/map-geocode/v2/geocode');
  url.searchParams.set('query', address);
  url.searchParams.set('count', '1');
  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'x-ncp-apigw-api-key-id': clientId,
      'x-ncp-apigw-api-key': clientSecret,
    },
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error(`NAVER_MAPS_GEOCODING_${response.status}`);
  const body = await response.json() as NaverGeocodeResponse;
  const first = body.addresses?.[0];
  const longitude = Number(first?.x);
  const latitude = Number(first?.y);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return { latitude, longitude, address: first?.roadAddress || first?.jibunAddress || address };
}
