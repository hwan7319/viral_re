import axios from 'axios';
import type { Campaign } from '../../db';
import { resolveCampaignCategory } from '../../category_classifier';
import { inferCampaignLocation } from '../../scraper-utils';

const BASE_URL = 'https://www.cheheomin.com';
const REQUEST = { headers: { Accept: 'application/json' }, timeout: 10_000 };

type CampaignKind = 'visit' | 'delivery' | 'press' | 'purchase-review';

type SourceCampaign = {
  campaignId: number;
  status?: string;
  channel?: string;
  category?: string;
  title?: string;
  address?: string;
  participantCount?: number;
  appliedCount?: number;
  benefits?: string | null;
  mission?: string | null;
  thumbnailUrl?: string;
  recruitmentStartDate?: string | null;
  recruitmentEndDate?: string | null;
};

type ListResponse = { results?: SourceCampaign[]; nextCursor?: string | null };

const ENDPOINTS: Array<{ kind: CampaignKind; path: string }> = [
  { kind: 'visit', path: '/api/v2/campaigns/visit/filter?sort=latest&size=100' },
  { kind: 'delivery', path: '/api/v1/campaigns/delivery/filter?sort=latest&size=100' },
  { kind: 'press', path: '/api/v1/campaigns/press/filter?sort=latest&size=100' },
  { kind: 'purchase-review', path: '/api/v2/campaigns/purchase-review/filter?sort=latest&size=100' },
];

const text = (value: string | null | undefined) => (value || '').replace(/\s+/g, ' ').trim();

/** The source API stores instants; display its published deadline in Korea time. */
export function cheheominDate(value: string | null | undefined): string {
  if (!value || Number.isNaN(Date.parse(value))) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(value));
}

/** Channel abbreviations are source-defined. Unknown channels deliberately remain etc. */
export function detectCheheominPlatform(channel: string | undefined): Campaign['platform'] {
  switch ((channel || '').toUpperCase()) {
    case 'NB': return 'blog';
    case 'NC': return 'clip';
    case 'IR':
    case 'IP': return 'instagram';
    case 'YV':
    case 'YS': return 'youtube';
    default: return 'etc';
  }
}

function campaignUrl(kind: CampaignKind, campaignId: number): string {
  return `${BASE_URL}/campaign/${kind}/${campaignId}`;
}

function detailPath(kind: CampaignKind, campaignId: number): string {
  const version = kind === 'visit' || kind === 'delivery' || kind === 'press' ? 'v1' : 'v2';
  return `/api/${version}/campaigns/${kind}/${campaignId}`;
}

function initialLocation(kind: CampaignKind, row: SourceCampaign, platform: Campaign['platform']): string {
  if (kind === 'delivery' || kind === 'purchase-review') return '재택';
  return inferCampaignLocation(text(row.title), `${text(row.address)} ${text(row.category)}`, platform, text(row.address)) || '';
}

function toCampaign(kind: CampaignKind, row: SourceCampaign, now: string): Campaign | null {
  const title = text(row.title);
  if (!row.campaignId || !title) return null;
  const platform = detectCheheominPlatform(row.channel);
  const description = text(row.benefits);
  const resolved = resolveCampaignCategory({
    title,
    description: `${description} ${text(row.category)}`,
    rawCategories: row.category ? [row.category] : [],
    dataSource: 'api',
  });
  return {
    id: `cheheomin-${kind}-${row.campaignId}`,
    title,
    description,
    mission: '',
    platform,
    category: resolved.category,
    location: initialLocation(kind, row, platform),
    campaignUrl: campaignUrl(kind, row.campaignId),
    imageUrl: text(row.thumbnailUrl),
    targetSite: '체험인',
    limitCount: Number(row.participantCount) || 0,
    applyCount: Number(row.appliedCount) || 0,
    startDate: cheheominDate(row.recruitmentStartDate),
    endDate: cheheominDate(row.recruitmentEndDate),
    createdAt: now,
    updatedAt: now,
    dataSource: 'api',
    sourceCategory: text(row.category) || undefined,
    categoryEvidence: resolved.evidence,
    categoryConfidence: resolved.confidence,
    categoryRuleVersion: resolved.ruleVersion,
  };
}

async function fetchList(kind: CampaignKind, path: string): Promise<SourceCampaign[]> {
  const rows: SourceCampaign[] = [];
  let url = path;
  // Cursor pagination is only needed by the busy visit list, but works for every list endpoint.
  for (let page = 0; page < 20 && url; page += 1) {
    const response = await axios.get<ListResponse>(`${BASE_URL}${url}`, REQUEST);
    const data = response.data || {};
    rows.push(...(Array.isArray(data.results) ? data.results : []));
    url = data.nextCursor ? `${path}&cursor=${encodeURIComponent(data.nextCursor)}` : '';
  }
  return rows;
}

async function enrichDetails(campaigns: Array<{ kind: CampaignKind; sourceId: number; campaign: Campaign }>): Promise<Campaign[]> {
  const valid: Campaign[] = [];
  const concurrency = 6;
  for (let offset = 0; offset < campaigns.length; offset += concurrency) {
    const batch = await Promise.all(campaigns.slice(offset, offset + concurrency).map(async item => {
      try {
        const response = await axios.get<SourceCampaign>(`${BASE_URL}${detailPath(item.kind, item.sourceId)}`, REQUEST);
        const detail = response.data;
        // Detail state is authoritative. Never retain an archived item merely because a stale list page had it.
        if (detail?.status !== 'recruiting') return null;
        const description = text(detail.benefits) || item.campaign.description;
        const mission = text(detail.mission);
        const platform = detectCheheominPlatform(detail.channel) || item.campaign.platform;
        const resolved = resolveCampaignCategory({
          title: text(detail.title) || item.campaign.title,
          description: `${description} ${mission}`,
          rawCategories: detail.category ? [detail.category] : [],
          dataSource: 'api',
        });
        const campaign: Campaign = {
          ...item.campaign,
          title: text(detail.title) || item.campaign.title,
          description,
          mission,
          platform,
          location: initialLocation(item.kind, detail, platform) || item.campaign.location,
          imageUrl: text(detail.thumbnailUrl) || item.campaign.imageUrl,
          limitCount: Number(detail.participantCount) || item.campaign.limitCount,
          applyCount: Number(detail.appliedCount) || 0,
          startDate: cheheominDate(detail.recruitmentStartDate) || item.campaign.startDate || '',
          endDate: cheheominDate(detail.recruitmentEndDate) || item.campaign.endDate,
          sourceCategory: text(detail.category) || item.campaign.sourceCategory,
          category: resolved.category,
          categoryEvidence: resolved.evidence,
          categoryConfidence: resolved.confidence,
          categoryRuleVersion: resolved.ruleVersion,
        };
        return campaign;
      } catch (error) {
        console.warn(`[Parallel-Crawl] 체험인 상세 ${item.sourceId} skipped:`, error instanceof Error ? error.message : String(error));
        return null;
      }
    }));
    valid.push(...batch.filter((campaign): campaign is Campaign => campaign !== null));
  }
  return valid;
}

export async function scrape(keyword: string): Promise<Campaign[]> {
  const lists = await Promise.all(ENDPOINTS.map(async endpoint => ({
    kind: endpoint.kind,
    rows: await fetchList(endpoint.kind, endpoint.path),
  })));
  const now = new Date().toISOString();
  const deduplicated = new Map<string, { kind: CampaignKind; sourceId: number; campaign: Campaign }>();
  for (const { kind, rows } of lists) {
    for (const row of rows) {
      const campaign = toCampaign(kind, row, now);
      // List status is an inexpensive early guard; detail status is verified again below.
      if (campaign && row.status !== 'closed') deduplicated.set(campaign.id, { kind, sourceId: row.campaignId, campaign });
    }
  }
  const enriched = await enrichDetails([...deduplicated.values()]);
  const normalizedKeyword = text(keyword).toLowerCase();
  return normalizedKeyword
    ? enriched.filter(campaign => text(`${campaign.title} ${campaign.description} ${campaign.mission} ${campaign.location}`).toLowerCase().includes(normalizedKeyword))
    : enriched;
}
