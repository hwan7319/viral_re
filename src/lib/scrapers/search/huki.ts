import axios from 'axios';
import * as cheerio from 'cheerio';
import type { Campaign } from '../../db';
import { resolveCampaignCategory } from '../../category_classifier';
import { detectPlatform, HEADERS, inferCampaignLocation } from '../../scraper-utils';

const BASE_URL = 'https://www.huki.co.kr';
const text = (value: string) => value.replace(/\s+/g, ' ').trim();

// HUKI separates active campaigns by recruitment type. The home carousel is
// only a partial showcase, so it must not be the source of record.
const LIST_PATHS = [
  { path: '/theme/huki/skin/board/gallery/localCampaign.php', type: 'visit' },
  { path: '/theme/huki/skin/board/gallery/productCampaign.php', type: 'delivery' },
  { path: '/theme/huki/skin/board/gallery/newsCampaign.php', type: 'press' },
  { path: '/theme/huki/skin/board/gallery/reviewCampaign.php', type: 'delivery' },
] as const;

// HUKI publishes visit areas in a short source taxonomy such as
// `[홍대/마포]`, rather than the province/district form used by the search
// filters. Keep every published area token so a multi-area listing remains
// discoverable from each relevant district filter.
const HUKI_AREA_LOCATION: Array<{ match: RegExp; location: string }> = [
  { match: /강서|목동/, location: '서울 강서구 양천구' },
  { match: /홍대|마포/, location: '서울 마포구' },
  { match: /강남|논현/, location: '서울 강남구' },
  { match: /건대|왕십리/, location: '서울 광진구 성동구' },
  { match: /성북/, location: '서울 성북구' },
  { match: /강동|천호/, location: '서울 강동구' },
  { match: /안양|안산|광명/, location: '경기 안양시 안산시 광명시' },
  { match: /용인|분당|수원/, location: '경기 용인시 성남시 수원시' },
  { match: /남양주|구리|하남/, location: '경기 남양주시 구리시 하남시' },
  { match: /일산|파주/, location: '경기 고양시 파주시' },
];

export function inferHukiLocation(title: string, description: string, platform: string, type: typeof LIST_PATHS[number]['type']): string | undefined {
  if (type === 'delivery') return '재택';
  const inferred = inferCampaignLocation(title, description, platform);
  if (inferred) return inferred;
  const publishedArea = title.match(/^\[([^\]]+)\]/)?.[1] || '';
  const mapped = HUKI_AREA_LOCATION.find(entry => entry.match.test(publishedArea));
  if (mapped) return mapped.location;
  if (/^(부산|대구|대전|광주|울산|강원|제주|충북|충남|전북|전남|경북|경남|세종)$/.test(publishedArea)) return publishedArea;
  return undefined;
}

type HukiDetail = Pick<Campaign, 'endDate' | 'description' | 'mission' | 'applyCount' | 'limitCount' | 'imageUrl' | 'location'>;

/** HUKI embeds the source-authored rich text in a public script for Shadow DOM rendering. */
function embeddedText(html: string, container: string): string {
  const escaped = container.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matched = html.match(new RegExp(`if\\s*\\(\\s*${escaped}\\s*\\)[\\s\\S]*?shadow\\.innerHTML\\s*\\+=\\s*\`([\\s\\S]*?)\`;`));
  return matched ? text(cheerio.load(matched[1]).text()) : '';
}

/** Only converts a published recruitment period; no date is inferred from D-day text alone. */
export function parseHukiDeadline(value: string, now = new Date()): string {
  const matched = text(value).match(/(\d{1,2})\s*[./월-]\s*(\d{1,2})\s*[~～–—-]\s*(\d{1,2})\s*[./월-]\s*(\d{1,2})/);
  if (!matched) return '';
  const [, startMonth, , endMonth, endDay] = matched;
  const month = Number(endMonth);
  const day = Number(endDay);
  if (month < 1 || month > 12 || day < 1 || day > 31) return '';
  let year = now.getFullYear();
  if (month < Number(startMonth) || month < now.getMonth() + 1 - 6) year += 1;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Use only a source-published address; do not derive a visit area from venue names. */
export function extractHukiDetailLocation(value: string): string | undefined {
  const address = text(value).match(/(?:주소|매장\s*주소)\s*[:：]?\s*([^#\n]{2,80})/i)?.[1] || '';
  return inferCampaignLocation('', address);
}

export function parseHukiDetail(html: string, now = new Date()): HukiDetail {
  const $ = cheerio.load(html);
  const countText = text($('.info_menu li').filter((_, element) => /신청한\s*리뷰어/.test(text($(element).text()))).first().text());
  const counts = countText.match(/(\d[\d,]*)\s*\/\s*(\d[\d,]*)/);
  const schedule = text($('.right_grid ul').filter((_, element) => text($(element).find('li').first().text()) === '모집기간').first().find('li').eq(1).text());
  const fallbackBenefit = text($('.right > .black').filter((_, element) => text($(element).text()) === '제공내역').first().next('.gray').text());
  const imageUrl = $('.info_cont > .img img').first().attr('src') || '';
  const description = embeddedText(html, 'cpBenefitsContainer') || fallbackBenefit;
  const mission = embeddedText(html, 'cpMissionContainer');
  const location = extractHukiDetailLocation(`${description}\n${mission}`);
  return {
    endDate: parseHukiDeadline(schedule, now),
    description,
    mission,
    ...(location ? { location } : {}),
    applyCount: counts ? Number(counts[1].replace(/,/g, '')) : 0,
    limitCount: counts ? Number(counts[2].replace(/,/g, '')) : 0,
    imageUrl,
  };
}

async function enrichDetails(campaigns: Campaign[]): Promise<void> {
  const concurrency = 4;
  const fetchDetail = async (url: string) => {
    try {
      return await axios.get(url, { headers: HEADERS, timeout: 8_000 });
    } catch {
      // HUKI occasionally resets a detail connection while the public home
      // page remains healthy. Retry once before preserving the list value.
      return axios.get(url, { headers: HEADERS, timeout: 10_000 });
    }
  };
  for (let offset = 0; offset < campaigns.length; offset += concurrency) {
    await Promise.all(campaigns.slice(offset, offset + concurrency).map(async campaign => {
      try {
        const response = await fetchDetail(campaign.campaignUrl);
        const facts = parseHukiDetail(String(response.data || ''));
        if (facts.endDate) campaign.endDate = facts.endDate;
        if (facts.description) campaign.description = facts.description;
        if (facts.mission) campaign.mission = facts.mission;
        if (facts.location) campaign.location = facts.location;
        if (facts.imageUrl) campaign.imageUrl = facts.imageUrl;
        if (facts.limitCount > 0) {
          campaign.applyCount = facts.applyCount;
          campaign.limitCount = facts.limitCount;
        }
        campaign.dataSource = 'detail';
        const resolved = resolveCampaignCategory({ title: campaign.title, description: campaign.description, dataSource: 'detail' });
        campaign.category = resolved.category;
        campaign.categoryEvidence = resolved.evidence;
        campaign.categoryConfidence = resolved.confidence;
        campaign.categoryRuleVersion = resolved.ruleVersion;
      } catch (error) {
        console.warn(`[Parallel-Crawl] 후키 상세 ${campaign.id} skipped:`, error instanceof Error ? error.message : String(error));
      }
    }));
  }
}

export async function scrape(keyword: string): Promise<Campaign[]> {
  const responses = await Promise.all(LIST_PATHS.map(async source => ({
    ...source,
    response: await axios.get(`${BASE_URL}${source.path}`, { headers: HEADERS, timeout: 10_000 }),
  })));
  const now = new Date().toISOString();
  const collected = new Map<string, Campaign>();

  for (const source of responses) {
    const $ = cheerio.load(String(source.response.data || ''));
    // The homepage carousel uses `.swiper-fix`; the authoritative type lists
    // deliberately do not. Match the source's campaign attributes instead.
    $('a[data-bo_table="campaign"][data-wr_id]').each((_, element) => {
      const card = $(element);
      const sourceId = card.attr('data-wr_id') || '';
      const cardText = text(card.text());
      if (!sourceId || !cardText.includes('모집중')) return;
      const title = text(card.find('.t_tit').text());
      const description = text(card.find('.t_sub').text());
      if (!title) return;
      const platformText = text(card.find('.t_top span').first().text());
      const countText = text(card.find('.t_bottom').text());
      const counts = countText.match(/신청\s*([\d,]+)\s*\/\s*([\d,]+)\s*명?/);
      const imageUrl = card.find('img').first().attr('src') || '';
      const platform = detectPlatform(platformText, platformText);
      const location = inferHukiLocation(title, description, platform, source.type);
      const resolved = resolveCampaignCategory({ title, description, dataSource: 'list' });
      const id = `huki-${sourceId}`;
      collected.set(id, {
        id, title, description, mission: '', platform, category: resolved.category, location,
        campaignUrl: `${BASE_URL}/bbs/board.php?bo_table=campaign&wr_id=${sourceId}`,
        imageUrl, targetSite: '후키',
        limitCount: counts ? Number(counts[2].replace(/,/g, '')) : 0,
        applyCount: counts ? Number(counts[1].replace(/,/g, '')) : 0,
        startDate: '', endDate: '', createdAt: now, updatedAt: now, dataSource: 'list',
        categoryEvidence: resolved.evidence, categoryConfidence: resolved.confidence, categoryRuleVersion: resolved.ruleVersion,
      });
    });
  }

  const campaigns = [...collected.values()];
  await enrichDetails(campaigns);
  const normalizedKeyword = text(keyword).toLowerCase();
  return normalizedKeyword
    ? campaigns.filter(campaign => text(`${campaign.title} ${campaign.description} ${campaign.mission || ''} ${campaign.location || ''}`).toLowerCase().includes(normalizedKeyword))
    : campaigns;
}
