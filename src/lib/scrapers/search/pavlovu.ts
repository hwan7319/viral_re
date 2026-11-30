import axios from 'axios';
import * as cheerio from 'cheerio';
import type { Campaign } from '../../db';
import { resolveCampaignCategory } from '../../category_classifier';
import { HEADERS, inferCampaignLocation } from '../../scraper-utils';

const BASE_URL = 'https://pavlovu.com';
const LIST_PATHS = [
  '/review_campaign_list.php?category_id=001A',
  '/review_campaign_list.php?category_id=002A',
  '/review_press_campaign_list.php',
];
const text = (value: string) => value.replace(/\s+/g, ' ').trim();

type PavlovuDetail = Pick<Campaign, 'endDate' | 'description' | 'mission' | 'applyCount' | 'limitCount' | 'imageUrl'>;

function absoluteUrl(value: string): string {
  if (!value) return '';
  if (value.startsWith('//')) return `https:${value}`;
  if (value.startsWith('http')) return value;
  return `${BASE_URL}/${value.replace(/^\.\//, '').replace(/^\//, '')}`;
}

/** Platform badges are source-authored. A shopping-mall-only badge is not a blog campaign. */
export function detectPavlovuPlatform(labels: string): Campaign['platform'] {
  const value = text(labels).toLowerCase();
  if (/쿠팡|coupang/.test(value)) return 'coupang';
  if (/틱톡|tiktok/.test(value)) return 'tiktok';
  if (/쇼츠|유튜브|youtube/.test(value)) return 'youtube';
  if (/릴스|인스타|instagram/.test(value)) return 'instagram';
  if (/클립|clip/.test(value)) return 'clip';
  if (/블로그|blog|네이버/.test(value)) return 'blog';
  return 'etc';
}

/** Reads the exact application deadline emitted in Pavlovu's public calendar payload. */
export function parsePavlovuDeadline(html: string): string {
  const $ = cheerio.load(html);
  const calendar = $('.pvcal[data-ev]').first().attr('data-ev') || '';
  const published = calendar.match(/"t":"apply"[^}]*"e":"(\d{4}-\d{2}-\d{2})"/);
  if (published) return published[1];
  // Older public pages expose only a display string with no year: do not guess it.
  const deadline = text($('.pvd_facts div').filter((_, element) => text($(element).find('small').text()) === '신청 마감').first().find('b').text());
  return deadline.match(/(20\d{2}-\d{2}-\d{2})/)?.[1] || '';
}

export function parsePavlovuDetail(html: string): PavlovuDetail {
  const $ = cheerio.load(html);
  const detailRows = $('.pvi_r');
  const directBenefit = detailRows.filter((_, element) => text($(element).find('dt').text()) === '제공내역').first();
  // Legacy public campaigns use the product name itself as the first fact label
  // instead of the newer “제공내역” label. Preserve that source value, while
  // never substituting policy, shipping, or application instructions as benefit.
  const fallbackBenefit = detailRows.filter((_, element) => {
    const label = text($(element).find('dt').text());
    return !!label && !/특이사항|배송|신청|유의사항|예약|미션/.test(label);
  }).first();
  const benefit = text((directBenefit.length ? directBenefit : fallbackBenefit).find('dd').text());
  const mission = text($('.pvd_mis').first().find('div').text());
  const counts = text($('.pvd_chance span').first().text()).match(/(\d[\d,]*)\s*\/\s*(\d[\d,]*)\s*명\s*선정/);
  return {
    endDate: parsePavlovuDeadline(html),
    description: benefit,
    mission,
    applyCount: counts ? Number(counts[1].replace(/,/g, '')) : 0,
    limitCount: counts ? Number(counts[2].replace(/,/g, '')) : 0,
    imageUrl: absoluteUrl($('.pvd_pimg img').first().attr('src') || ''),
  };
}

async function enrichDetails(campaigns: Campaign[]): Promise<void> {
  const concurrency = 6;
  for (let offset = 0; offset < campaigns.length; offset += concurrency) {
    await Promise.all(campaigns.slice(offset, offset + concurrency).map(async campaign => {
      try {
        const response = await axios.get(campaign.campaignUrl, { headers: HEADERS, timeout: 8_000 });
        const facts = parsePavlovuDetail(String(response.data || ''));
        if (facts.endDate) campaign.endDate = facts.endDate;
        if (facts.description) campaign.description = facts.description;
        if (facts.mission) campaign.mission = facts.mission;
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
        console.warn(`[Parallel-Crawl] 파블로 상세 ${campaign.id} skipped:`, error instanceof Error ? error.message : String(error));
      }
    }));
  }
}

export async function scrape(keyword: string): Promise<Campaign[]> {
  const responses = await Promise.all(LIST_PATHS.map(path => axios.get(`${BASE_URL}${path}`, { headers: HEADERS, timeout: 10_000 })));
  const now = new Date().toISOString();
  const collected = new Map<string, Campaign>();

  for (const response of responses) {
    const $ = cheerio.load(String(response.data || ''));
    $('.pvlist > li.pvli').each((_, element) => {
      const card = $(element);
      const href = card.find('a[href*="review_campaign.php?cp_id="]').first().attr('href') || '';
      const sourceId = href.match(/[?&]cp_id=(\d+)/)?.[1] || '';
      const badge = text(card.find('.pvc_bg').first().text());
      const closed = /모집마감/.test(badge) || /모집마감/.test(text(card.find('.pvc_so').text()));
      const title = text(card.find('strong').first().text());
      if (!sourceId || !title || closed) return;
      const labels = card.find('.pvc_pl i').map((__, badgeElement) => text($(badgeElement).text())).get().join(' ');
      const typeAndCategory = text(card.find('.pvc_pn').text());
      const limit = text(card.find('.pvc_mt').text()).match(/(\d[\d,]*)\s*명\s*모집/);
      const platform = detectPavlovuPlatform(labels);
      const location = /배송|구매/.test(typeAndCategory) ? '재택' : inferCampaignLocation(title, typeAndCategory, platform);
      const resolved = resolveCampaignCategory({ title, description: typeAndCategory, dataSource: 'list' });
      const id = `pavlovu-${sourceId}`;
      collected.set(id, {
        id, title, description: '', mission: '', platform, category: resolved.category, location,
        campaignUrl: absoluteUrl(href), imageUrl: absoluteUrl(card.find('img').first().attr('src') || ''), targetSite: '파블로',
        limitCount: limit ? Number(limit[1].replace(/,/g, '')) : 0, applyCount: 0,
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
