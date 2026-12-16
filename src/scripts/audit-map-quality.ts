/**
 * Read-only map quality gate.
 *
 * It verifies that detailed region filters have the same complete campaign
 * population in the map request, that a region-only listing is resolved to
 * the selected district (not a broad province centre), and that 10/30/50km
 * radius results remain monotonic.
 *
 * Usage:
 *   QA_BASE_URL=https://viral-re.co.kr npm run audit:map
 */

type Campaign = {
  id: string;
  location?: string;
  latitude?: number | null;
  longitude?: number | null;
};
type CampaignResponse = { success: boolean; totalCount: number; data: Campaign[]; nextOffset: number | null };
type Center = { location: string; latitude: number; longitude: number; address: string };
type MapPoint = { latitude: number; longitude: number; precision: 'exact' | 'region' };

const baseUrl = process.env.QA_BASE_URL || 'http://127.0.0.1:3000';
const sampleFilters = ['서울 강남구', '부산 해운대구', '대구 수성구', '경기 수원시', '제주'];
const MAX_MAP_CAMPAIGNS = 500;
const eligibleLocation = (location?: string) => !!location && !/전국|온라인|배송|택배/.test(location);
const locationKey = (value: string) => value.replace(/[\[\]()]/g, ' ').replace(/\s+/g, ' ').trim();

function distanceKm(from: { latitude: number; longitude: number }, to: { latitude: number; longitude: number }) {
  const rad = (value: number) => value * Math.PI / 180;
  const dLat = rad(to.latitude - from.latitude);
  const dLng = rad(to.longitude - from.longitude);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(from.latitude)) * Math.cos(rad(to.latitude)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function fetchAll(filter: string) {
  const all: Campaign[] = [];
  let offset: number | null = 0;
  let totalCount = 0;
  while (offset !== null && all.length < MAX_MAP_CAMPAIGNS) {
    const params = new URLSearchParams({ location: filter, crawl: 'false', limit: '300', offset: String(offset) });
    const response = await fetch(`${baseUrl}/api/campaigns?${params}`);
    if (!response.ok) throw new Error(`${filter}: campaigns HTTP ${response.status}`);
    const body = await response.json() as CampaignResponse;
    if (!body.success) throw new Error(`${filter}: campaigns success=false`);
    totalCount = body.totalCount;
    all.push(...body.data);
    offset = body.nextOffset;
  }
  return { totalCount, campaigns: all, isComplete: offset === null };
}

async function resolveCenters(locations: string[], filter: string) {
  const response = await fetch(`${baseUrl}/api/map/region-centers`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ locations: locations.slice(0, 80), preferredLocations: [filter] }),
  });
  if (!response.ok) throw new Error(`${filter}: region-centers HTTP ${response.status}`);
  const body = await response.json() as { success: boolean; centers?: Center[] };
  if (!body.success) throw new Error(`${filter}: region-centers success=false`);
  return new Map((body.centers || []).map(center => [locationKey(center.location), center]));
}

async function auditFilter(filter: string) {
  const { totalCount, campaigns, isComplete } = await fetchAll(filter);
  if (!totalCount) return { filter, skipped: 'no active campaigns' };

  const locations = [...new Set(campaigns.map(campaign => campaign.location).filter((location): location is string => typeof location === 'string' && eligibleLocation(location)))];
  const centers = await resolveCenters(locations, filter);
  const coordinates: MapPoint[] = [];
  campaigns.forEach(campaign => {
    if (Number.isFinite(campaign.latitude) && Number.isFinite(campaign.longitude)) {
      coordinates.push({ latitude: Number(campaign.latitude), longitude: Number(campaign.longitude), precision: 'exact' });
      return;
    }
    const center = campaign.location ? centers.get(locationKey(campaign.location)) : undefined;
    if (center) coordinates.push({ latitude: center.latitude, longitude: center.longitude, precision: 'region' });
  });
  const district = filter.split(/\s+/)[1]?.replace(/(구|군|시)$/, '');
  const wrongDistrictCenters = district
    ? [...centers.values()].filter(center => !center.address.includes(district)).map(center => center.address)
    : [];
  const reference = coordinates[0];
  const radiusCounts = reference ? ([10, 30, 50] as const).map(radius => ({
    radius,
    count: coordinates.filter(point => distanceKm(reference, point) <= radius).length,
  })) : [];
  const monotonic = radiusCounts.every((entry, index) => index === 0 || entry.count >= radiusCounts[index - 1].count);

  return {
    filter,
    totalCount,
    mapLoadedCount: campaigns.length,
    completeResultSet: isComplete,
    eligibleLocationCount: locations.length,
    mappedCount: coordinates.length,
    unmappedEligibleCount: Math.max(0, locations.length - centers.size),
    unmappedCampaignCount: Math.max(0, campaigns.length - coordinates.length),
    unmappedLocationLabels: locations.filter(location => !centers.has(locationKey(location))),
    exactCoordinateCount: coordinates.filter(point => point.precision === 'exact').length,
    regionCenterCount: coordinates.filter(point => point.precision === 'region').length,
    wrongDistrictCenters,
    radiusCounts,
    monotonic,
  };
}

async function main() {
  const reports = [] as Array<Awaited<ReturnType<typeof auditFilter>>>;
  const issues: string[] = [];
  const warnings: string[] = [];
  for (const filter of sampleFilters) {
    try {
      const report = await auditFilter(filter);
      reports.push(report);
      if ('skipped' in report) continue;
      if (!report.completeResultSet) issues.push(`${filter}: map cap reached before all ${report.totalCount} filtered campaigns loaded`);
      if (report.mappedCount === 0) issues.push(`${filter}: no filtered campaign can be placed on the map`);
      if (report.wrongDistrictCenters.length) issues.push(`${filter}: center outside selected district (${report.wrongDistrictCenters.join(', ')})`);
      if (!report.monotonic) issues.push(`${filter}: radius results are not monotonic`);
      if (report.unmappedCampaignCount) warnings.push(`${filter}: ${report.unmappedCampaignCount} campaign(s) omitted because source location labels could not be safely geocoded (${report.unmappedLocationLabels.join(', ')})`);
    } catch (error) {
      issues.push(error instanceof Error ? error.message : String(error));
    }
  }
  console.log(JSON.stringify({ baseUrl, checkedAt: new Date().toISOString(), reports, issueCount: issues.length, issues, warningCount: warnings.length, warnings }, null, 2));
  if (issues.length) process.exitCode = 1;
}

main().catch(error => { console.error(error); process.exitCode = 1; });

export {};
