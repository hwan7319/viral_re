import { getCrawlingHealth, insertOrUpdateCampaigns, logCrawling, logKeywordCrawl, type Campaign } from './db';
import { assessSourceQuality, qualityWarningMessage, type SourceQuality } from './source-quality';
import { scrape as gangnam } from './scrapers/search/gangnam';
import { scrape as dinnerqueen } from './scrapers/search/dinnerqueen';
import { scrape as fourblog } from './scrapers/search/fourblog';
import { scrape as reviewnote } from './scrapers/search/reviewnote';
import { scrape as cloudreview } from './scrapers/search/cloudreview';
import { scrape as revu } from './scrapers/search/revu';
import { scrape as mible } from './scrapers/search/mible';
import { scrape as ringble_categories } from './scrapers/search/ringble_categories';
import { scrape as cometoplay } from './scrapers/search/cometoplay';
import { scrape as modublog } from './scrapers/search/modublog';
import { scrape as assaview_pages } from './scrapers/search/assaview_pages';
import { scrape as ohmyblog } from './scrapers/search/ohmyblog';
import { scrape as ingram } from './scrapers/search/ingram';
import { scrape as bloglab } from './scrapers/search/bloglab';
import { scrape as huki } from './scrapers/search/huki';
import { scrape as pavlovu } from './scrapers/search/pavlovu';
import { scrape as reviewus } from './scrapers/search/reviewus';
import { scrape as cheheomin } from './scrapers/search/cheheomin';
import { ReviewPlaceScraper } from './scrapers/06_reviewplace';
import { getMibleSessionCookie } from './mible_auth';
export { detectPlatform, generateRealMission } from './scraper-utils';
// Keep one current implementation per source. The retired Ringble/AssaView URLs
// returned 404 and previously made a healthy source look like a partial failure.
const reviewplace = (keyword: string) => ReviewPlaceScraper.scrapeList(keyword);
const SOURCE_FAILURE_BACKOFF_MS = 6 * 60 * 60_000;
type CrawlerSpec = {
  targetSite: string;
  scrape: (keyword: string) => Promise<Campaign[]>;
  supportsKeywordSearch: boolean;
  unavailableReason?: () => string;
};
const scrapers: readonly CrawlerSpec[] = [
  { targetSite: '강남맛집', scrape: gangnam, supportsKeywordSearch: true }, { targetSite: '디너의여왕', scrape: dinnerqueen, supportsKeywordSearch: true }, { targetSite: '포블로그', scrape: fourblog, supportsKeywordSearch: true }, { targetSite: '리뷰노트', scrape: reviewnote, supportsKeywordSearch: true },
  { targetSite: '클라우드리뷰', scrape: cloudreview, supportsKeywordSearch: true }, { targetSite: '레뷰', scrape: revu, supportsKeywordSearch: true, unavailableReason: () => getMibleSessionCookie() ? '' : 'Mible requires an approved crawler session (MIBLE_SESSION_COOKIE or MIBLE_LARAVEL_SESSION)' }, { targetSite: '링블', scrape: ringble_categories, supportsKeywordSearch: false },
  { targetSite: '놀러와체험단', scrape: cometoplay, supportsKeywordSearch: true }, { targetSite: '모블', scrape: modublog, supportsKeywordSearch: true }, { targetSite: '아싸뷰', scrape: assaview_pages, supportsKeywordSearch: true }, { targetSite: '오마이블로그', scrape: ohmyblog, supportsKeywordSearch: true },
  { targetSite: '리뷰플레이스', scrape: reviewplace, supportsKeywordSearch: true }, { targetSite: '인그램', scrape: ingram, supportsKeywordSearch: true }, { targetSite: '블로그랩', scrape: bloglab, supportsKeywordSearch: true }, { targetSite: '후키', scrape: huki, supportsKeywordSearch: true }, { targetSite: '파블로', scrape: pavlovu, supportsKeywordSearch: true }, { targetSite: '리뷰어스', scrape: reviewus, supportsKeywordSearch: true }, { targetSite: '체험인', scrape: cheheomin, supportsKeywordSearch: true },
];

export const MAINTAINED_CRAWLER_SITES = scrapers.map(({ targetSite }) => targetSite);
export const KEYWORD_SEARCH_SITES = scrapers.filter(({ supportsKeywordSearch }) => supportsKeywordSearch).map(({ targetSite }) => targetSite);

export function sourceBackoffRemaining(status: string | undefined, executedAt: string | undefined, now = Date.now()): number {
  if (status !== 'FAILED' || !executedAt) return 0;
  const elapsed = now - Date.parse(executedAt);
  if (!Number.isFinite(elapsed) || elapsed >= SOURCE_FAILURE_BACKOFF_MS) return 0;
  return Math.max(0, SOURCE_FAILURE_BACKOFF_MS - elapsed);
}

export type SourceCollectionResult = {
  targetSite: string;
  status: 'SUCCESS' | 'EMPTY' | 'FAILED';
  collectedCount: number;
  matchedCount?: number;
  durationMs: number;
  errorMessage?: string;
  quality?: SourceQuality;
};

/** A source list can be collected successfully without containing the user's query. */
export function isCampaignKeywordMatch(campaign: Campaign, keyword: string): boolean {
  const query = keyword.trim().toLowerCase();
  if (!query) return true;
  const tags = (campaign.searchKeywords || '').split(',').map(value => value.trim().toLowerCase());
  if (tags.includes(query)) return true;
  return [campaign.title, campaign.description, campaign.location, campaign.mission, campaign.sourceCategory]
    .filter((value): value is string => Boolean(value))
    .some(value => value.toLowerCase().includes(query));
}

export async function collectCampaignsWithReport(
  keyword: string,
  recordHealth = false,
  excludedSites: readonly string[] = [],
  includedSites: readonly string[] = [],
): Promise<{ campaigns: Campaign[]; sources: SourceCollectionResult[] }> {
  const outcomes: SourceCollectionResult[] = [];
  const collected = new Map<string, Campaign>();
  // Read the last completed run before logging this run. A warning never
  // deletes records; it gives operators a signal to investigate source drift.
  const healthRows = await getCrawlingHealth();
  const healthBySite = new Map(healthRows.map(item => [item.targetSite, item]));
  const priorCounts = recordHealth
    ? new Map(healthRows.filter(item => item.status === 'SUCCESS').map(item => [item.targetSite, item.collectedCount]))
    : new Map<string, number>();
  const requested = new Set(includedSites);
  const hasKeyword = Boolean(keyword.trim());
  const eligibleScrapers = scrapers.filter(({ targetSite, supportsKeywordSearch }) =>
    !excludedSites.includes(targetSite) && (!requested.size || requested.has(targetSite)) && (!hasKeyword || supportsKeywordSearch),
  );
  const scheduledScrapers = eligibleScrapers.filter(({ targetSite, unavailableReason }) => {
    if (unavailableReason?.()) return false;
    const health = healthBySite.get(targetSite);
    return sourceBackoffRemaining(health?.status, health?.executedAt) === 0;
  });
  for (const { targetSite, unavailableReason } of eligibleScrapers) {
    const reason = unavailableReason?.();
    const health = healthBySite.get(targetSite);
    const backoff = sourceBackoffRemaining(health?.status, health?.executedAt);
    if (reason || backoff) {
      outcomes.push({
        targetSite,
        status: 'FAILED',
        collectedCount: 0,
        matchedCount: 0,
        durationMs: 0,
        errorMessage: reason || `${targetSite} retry paused for ${Math.ceil(backoff / 60_000)} minutes after the last upstream failure`,
      });
    }
  }
  // Limit concurrent sites, not the number of returned campaigns.
  for (let offset = 0; offset < scheduledScrapers.length; offset += 3) {
    const results = await Promise.all(scheduledScrapers.slice(offset, offset + 3).map(async ({ targetSite, scrape }) => {
      const started = Date.now();
      try {
        const campaigns = await scrape(keyword);
        const quality = assessSourceQuality(campaigns, priorCounts.get(targetSite));
        return {
          targetSite,
          campaigns,
          report: {
            targetSite,
            status: campaigns.length ? 'SUCCESS' as const : 'EMPTY' as const,
            collectedCount: campaigns.length,
            matchedCount: keyword ? campaigns.filter(campaign => isCampaignKeywordMatch(campaign, keyword)).length : campaigns.length,
            durationMs: Date.now() - started,
            errorMessage: qualityWarningMessage(quality),
            quality,
          },
        };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        return { targetSite, campaigns: [], report: { targetSite, status: 'FAILED' as const, collectedCount: 0, durationMs: Date.now() - started, errorMessage } };
      }
    }));
    for (const { campaigns, report } of results) {
      outcomes.push(report);
      if (report.status === 'FAILED') console.error(`Site scraper failed (${report.targetSite})`, report.errorMessage);
      for (const campaign of campaigns) {
        const previous = collected.get(campaign.id);
        collected.set(campaign.id, { ...previous, ...campaign, description: campaign.description && campaign.description !== campaign.title ? campaign.description : previous?.description || '', endDate: campaign.endDate || previous?.endDate || '' });
      }
    }
  }
  if (recordHealth) {
    await Promise.all(outcomes.map(result => logCrawling(result.targetSite, result.status, result.collectedCount, result.errorMessage)));
  }
  return { campaigns: [...collected.values()], sources: outcomes };
}

export async function collectCampaigns(keyword: string, includedSites: readonly string[] = []): Promise<Campaign[]> {
  return (await collectCampaignsWithReport(keyword, false, [], includedSites)).campaigns;
}
export async function crawlKeywordOnDemandParallel(
  keyword: string,
  includedSites: readonly string[] = [],
  recordHealth = false,
): Promise<number> {
  return (await crawlKeywordOnDemandWithReport(keyword, includedSites, recordHealth)).collectedCount;
}

export async function crawlKeywordOnDemandWithReport(
  keyword: string,
  includedSites: readonly string[] = [],
  recordHealth = false,
): Promise<{ collectedCount: number; matchedCount: number; sources: SourceCollectionResult[] }> {
  const { campaigns, sources } = await collectCampaignsWithReport(keyword, recordHealth, [], includedSites);
  if (campaigns.length) await insertOrUpdateCampaigns(campaigns);
  // Keep source-by-source evidence even though normal keyword crawls do not
  // update broad source freshness. It is used to diagnose first-search gaps.
  if (keyword.trim()) await logKeywordCrawl(keyword, sources);
  return { collectedCount: campaigns.length, matchedCount: campaigns.filter(campaign => isCampaignKeywordMatch(campaign, keyword)).length, sources };
}
