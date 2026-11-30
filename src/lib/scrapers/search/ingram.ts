import axios from 'axios';
import * as cheerio from 'cheerio';
import type { Campaign } from '../../db';
import { resolveCampaignCategory } from '../../category_classifier';
import { detectPlatform, HEADERS, inferCampaignLocation } from '../../scraper-utils';

const BASE_URL = 'https://www.ingram.co.kr';

type IngramDetail = {
  endDate: string;
  description: string;
  mission: string;
  channels: string;
  applyCount: number;
  limitCount: number;
};

const text = (value: string) => value.replace(/\s+/g, ' ').trim();

/** Ingram publishes multiple registered channels as a dot-separated label. */
export function detectIngramPlatform(title: string, channels: string): Campaign['platform'] {
  const normalized = channels.toLowerCase();
  const hasBlog = /네이버\s*블로그|블로그|blog/.test(normalized);
  const hasInstagram = /인스타그램|인스타|instagram|릴스|reels?/.test(normalized);
  if (hasBlog && hasInstagram) return 'blog+instagram';
  return detectPlatform(title, channels);
}

function normalizeLocation(location: string): string {
  return text(location)
    .replace(/서울특별시/g, '서울')
    .replace(/부산광역시/g, '부산')
    .replace(/대구광역시/g, '대구')
    .replace(/인천광역시/g, '인천')
    .replace(/광주광역시/g, '광주')
    .replace(/대전광역시/g, '대전')
    .replace(/울산광역시/g, '울산')
    .replace(/세종특별자치시/g, '세종')
    .replace(/경기도/g, '경기')
    .replace(/강원특별자치도|강원도/g, '강원')
    .replace(/충청북도/g, '충북')
    .replace(/충청남도/g, '충남')
    .replace(/전북특별자치도|전라북도/g, '전북')
    .replace(/전라남도/g, '전남')
    .replace(/경상북도/g, '경북')
    .replace(/경상남도/g, '경남')
    .replace(/제주특별자치도/g, '제주');
}

/** Returns the published application end date only; rolling recruitment stays empty. */
export function parseIngramDeadline(schedule: string): string {
  const matched = text(schedule).match(
    /신청\s*(20\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})\s*(?:일)?\s*[~～–—-]\s*(20\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/,
  );
  if (!matched) return '';
  const [, , , , year, month, day] = matched;
  const monthNumber = Number(month);
  const dayNumber = Number(day);
  if (monthNumber < 1 || monthNumber > 12 || dayNumber < 1 || dayNumber > 31) return '';
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}

/** Parses only primary campaign facts; recommendation cards on the same page are ignored. */
export function parseIngramDetail(html: string): IngramDetail {
  const $ = cheerio.load(html);
  const byTestId = (id: string) => text($(`[data-testid="${id}"]`).first().text());
  const schedule = byTestId('campaign-detail-schedule');
  const description = byTestId('campaign-detail-offering');
  const mission = [
    byTestId('campaign-detail-mission-required'),
    byTestId('campaign-detail-mission-optional'),
  ].filter(Boolean).join('\n');
  const channels = byTestId('campaign-detail-mission-channels');
  const primaryText = text($('main').first().text());
  const counts = primaryText.match(/신청\s*현황\s*([\d,]+)\s*\/\s*([\d,]+)\s*명?/);

  return {
    endDate: parseIngramDeadline(schedule),
    description,
    mission,
    channels,
    applyCount: counts ? Number(counts[1].replace(/,/g, '')) : 0,
    limitCount: counts ? Number(counts[2].replace(/,/g, '')) : 0,
  };
}

async function enrichDetails(campaigns: Campaign[]): Promise<void> {
  const concurrency = 4;
  for (let offset = 0; offset < campaigns.length; offset += concurrency) {
    await Promise.all(campaigns.slice(offset, offset + concurrency).map(async campaign => {
      try {
        const response = await axios.get(campaign.campaignUrl, { headers: HEADERS, timeout: 8_000 });
        const facts = parseIngramDetail(String(response.data || ''));
        if (facts.endDate) campaign.endDate = facts.endDate;
        if (facts.description) campaign.description = facts.description;
        if (facts.mission) campaign.mission = facts.mission;
        if (facts.channels) campaign.platform = detectIngramPlatform(campaign.title, facts.channels);
        if (facts.limitCount > 0) {
          campaign.applyCount = facts.applyCount;
          campaign.limitCount = facts.limitCount;
        }
        campaign.dataSource = 'detail';
        const resolved = resolveCampaignCategory({
          title: campaign.title,
          description: `${campaign.description} ${campaign.mission || ''}`,
          rawCategories: campaign.sourceCategory ? [campaign.sourceCategory] : [],
          dataSource: 'detail',
        });
        campaign.category = resolved.category;
        campaign.categoryEvidence = resolved.evidence;
        campaign.categoryConfidence = resolved.confidence;
        campaign.categoryRuleVersion = resolved.ruleVersion;
      } catch (error) {
        console.warn(`[Parallel-Crawl] 인그램 상세 ${campaign.id} skipped:`, error instanceof Error ? error.message : String(error));
      }
    }));
  }
}

export async function scrape(keyword: string): Promise<Campaign[]> {
  const response = await axios.get(`${BASE_URL}/campaigns`, { headers: HEADERS, timeout: 8_000 });
  const $ = cheerio.load(String(response.data || ''));
  const now = new Date().toISOString();
  const collected = new Map<string, Campaign>();

  $('div.grid.campaigns article.card > a[data-testid="campaign-card"]').each((_, element) => {
    const card = $(element);
    const status = text(card.find('.thumb-mark').text());
    if (status !== '모집 중') return;

    const href = card.attr('href') || '';
    const sourceId = card.attr('data-campaign-id') || href.match(/\/campaigns\/([\w-]+)/)?.[1] || '';
    const title = text(card.find('h2, h3').first().text());
    if (!sourceId || !title) return;
    const sourceCategory = text(card.find('[data-testid="campaign-card-industry"]').text());
    const channels = text(card.find('[data-testid="campaign-card-channels"]').text());
    const meta = card.find('.meta').first();
    const location = normalizeLocation(text(meta.find('span').first().text()));
    const cardText = text(card.text());
    const quota = cardText.match(/모집\s*([\d,]+)\s*명/);
    const type = text(card.find('.type-label').first().text());
    const imageUrl = card.find('img').first().attr('src') || '';
    const campaignUrl = href.startsWith('http') ? href : `${BASE_URL}${href.startsWith('/') ? '' : '/'}${href}`;
    const initialLocation = type === '배송형'
      ? '재택'
      : inferCampaignLocation(title, `${sourceCategory} ${type}`, detectIngramPlatform(title, channels), location);
    const resolved = resolveCampaignCategory({
      title,
      description: `${sourceCategory} ${type}`,
      rawCategories: sourceCategory ? [sourceCategory] : [],
      dataSource: 'list',
    });
    const id = `ingram-${sourceId}`;
    collected.set(id, {
      id,
      title,
      description: '',
      mission: '',
      platform: detectIngramPlatform(title, channels),
      category: resolved.category,
      location: initialLocation,
      campaignUrl,
      imageUrl,
      targetSite: '인그램',
      limitCount: quota ? Number(quota[1].replace(/,/g, '')) : 0,
      applyCount: 0,
      startDate: '',
      endDate: '',
      createdAt: now,
      updatedAt: now,
      dataSource: 'list',
      sourceCategory: sourceCategory || undefined,
      categoryEvidence: resolved.evidence,
      categoryConfidence: resolved.confidence,
      categoryRuleVersion: resolved.ruleVersion,
    });
  });

  const campaigns = [...collected.values()];
  await enrichDetails(campaigns);
  const normalizedKeyword = text(keyword).toLowerCase();
  return normalizedKeyword
    ? campaigns.filter(campaign => text(`${campaign.title} ${campaign.description} ${campaign.mission || ''} ${campaign.location || ''}`).toLowerCase().includes(normalizedKeyword))
    : campaigns;
}
