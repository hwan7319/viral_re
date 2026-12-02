import axios from 'axios';
import * as cheerio from 'cheerio';
import type { Campaign } from '../../db';
import { resolveCampaignCategory } from '../../category_classifier';
import { detectPlatform, HEADERS, inferCampaignLocation } from '../../scraper-utils';

const BASE_URL = 'https://www.bloglab.kr';
const text = (value: string) => value.replace(/\s+/g, ' ').trim();
const searchableText = (value: string) => text(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');

/** BlogLab wraps location labels in brackets, so "부천 카페" must match "[부천] 카페". */
export function matchesBlogLabKeyword(campaign: Pick<Campaign, 'title' | 'description' | 'mission' | 'location'>, keyword: string): boolean {
  const tokens = searchableText(keyword).split(' ').filter(Boolean);
  if (!tokens.length) return true;
  const haystack = searchableText(`${campaign.title} ${campaign.description} ${campaign.mission || ''} ${campaign.location || ''}`);
  return tokens.every(token => haystack.includes(token));
}

type BlogLabDetail = Pick<Campaign, 'endDate' | 'description' | 'mission' | 'applyCount' | 'limitCount'>;

function absoluteUrl(value: string): string {
  if (!value) return '';
  if (value.startsWith('//')) return `https:${value}`;
  if (value.startsWith('http')) return value;
  return `${BASE_URL}/${value.replace(/^\.\//, '').replace(/^\//, '')}`;
}

function normalizeLocation(value: string): string {
  return text(value)
    .replace(/서울시/g, '서울')
    .replace(/인천시/g, '인천')
    .replace(/고양시/g, '경기 고양시')
    .replace(/파주시/g, '경기 파주시')
    .replace(/구리시/g, '경기 구리시')
    .replace(/성남시/g, '경기 성남시')
    .replace(/안양시/g, '경기 안양시')
    .replace(/부천시/g, '경기 부천시')
    .replace(/광주시/g, '경기 광주시')
    .replace(/전남광주시|광주광역시/g, '광주');
}

/** BlogLab labels unsupported social channels explicitly; do not mislabel them as blog. */
export function detectBlogLabPlatform(label: string): Campaign['platform'] {
  if (/스레드|구글\s*(?:스팟|블로그스팟)|블로그스팟/i.test(label)) return 'etc';
  return detectPlatform(label, label);
}

/** Converts BlogLab's published month/day application end date without fabricating a date for rolling recruitment. */
export function parseBlogLabDeadline(value: string, now = new Date()): string {
  const period = text(value).match(/(\d{1,2})\s*[./월-]\s*(\d{1,2})\s*(?:\([^)]*\))?\s*[~～–—-]\s*(\d{1,2})\s*[./월-]\s*(\d{1,2})/);
  if (!period) return '';
  const [, startMonth, , endMonth, endDay] = period;
  const month = Number(endMonth);
  const day = Number(endDay);
  if (month < 1 || month > 12 || day < 1 || day > 31) return '';
  let year = now.getFullYear();
  // A currently recruiting cross-year schedule beginning in December and ending
  // in January belongs to the next calendar year.
  if (Number(endMonth) < Number(startMonth) || month < now.getMonth() + 1 - 6) year += 1;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function parseBlogLabDetail(html: string, now = new Date()): BlogLabDetail {
  const $ = cheerio.load(html);
  const detailItems = $('.basic_form li');
  const fact = (label: string) => text(detailItems.filter((_, element) => text($(element).find('.tit_basic').first().text()).startsWith(label)).first().find('.content').first().text());
  const countText = text($('.iteminfo_right_fix .item_num').first().text());
  const counts = countText.match(/신청\s*([\d,]+)\s*\/\s*모집\s*([\d,]+)/);
  const schedule = text($('.iteminfo_right_fix .review_step_wrap .step').filter((_, element) => text($(element).find('em').text()).includes('리뷰어 신청기간')).first().find('b').text());
  return {
    endDate: parseBlogLabDeadline(schedule, now),
    description: fact('제공내역'),
    mission: [fact('리뷰작성시 안내사항'), fact('추가 안내사항')].filter(Boolean).join('\n'),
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
        const facts = parseBlogLabDetail(String(response.data || ''));
        if (facts.endDate) campaign.endDate = facts.endDate;
        if (facts.description) campaign.description = facts.description;
        if (facts.mission) campaign.mission = facts.mission;
        if (facts.limitCount > 0) {
          campaign.applyCount = facts.applyCount;
          campaign.limitCount = facts.limitCount;
        }
        campaign.dataSource = 'detail';
        const resolved = resolveCampaignCategory({
          title: campaign.title,
          // BlogLab repeats medical/liability warnings in every guide. They are
          // not campaign facts and must not turn food or product campaigns into
          // medical listings.
          description: campaign.description,
          dataSource: 'detail',
        });
        campaign.category = resolved.category;
        campaign.categoryEvidence = resolved.evidence;
        campaign.categoryConfidence = resolved.confidence;
        campaign.categoryRuleVersion = resolved.ruleVersion;
      } catch (error) {
        console.warn(`[Parallel-Crawl] 블로그랩 상세 ${campaign.id} skipped:`, error instanceof Error ? error.message : String(error));
      }
    }));
  }
}

export async function scrape(keyword: string): Promise<Campaign[]> {
  const response = await axios.get(`${BASE_URL}/`, { headers: HEADERS, timeout: 8_000 });
  const $ = cheerio.load(String(response.data || ''));
  const now = new Date().toISOString();
  const collected = new Map<string, Campaign>();

  $('.item_list_wrap .item_box_list > ul > li .box').each((_, element) => {
    const card = $(element);
    const href = card.find('a[href*="campaign.php?cp_id="]').first().attr('href') || '';
    const sourceId = href.match(/[?&]cp_id=(\d+)/)?.[1] || '';
    const title = text(card.find('.it_name').first().text());
    if (!sourceId || !title) return;
    const description = text(card.find('.it_description').first().text());
    const platformLabel = text(card.find('.top_info span').first().text());
    const optionText = text(card.find('.option2').text());
    const countText = text(card.find('.bl-card-counts').text());
    const counts = countText.match(/신청\s*([\d,]+)\s*명?\s*모집\s*([\d,]+)\s*명?/);
    const isDelivery = /배송형/.test(optionText) || /\[\s*제품\s*\/\s*배송형/.test(title);
    const sourceLocation = (title.match(/^\[([^\]]+)\]/)?.[1] || '')
      .replace(/^\d+차\s+/, '')
      .replace(/\s+\d+차$/, '');
    const platform = detectBlogLabPlatform(platformLabel);
    const location = isDelivery ? '재택' : inferCampaignLocation(title, description, platform, normalizeLocation(sourceLocation));
    const resolved = resolveCampaignCategory({ title, description, dataSource: 'list' });
    const id = `bloglab-${sourceId}`;
    collected.set(id, {
      id,
      title,
      description,
      mission: '',
      platform,
      category: resolved.category,
      location,
      campaignUrl: absoluteUrl(href),
      imageUrl: absoluteUrl(card.find('img.it_img').first().attr('src') || ''),
      targetSite: '블로그랩',
      limitCount: counts ? Number(counts[2].replace(/,/g, '')) : 0,
      applyCount: counts ? Number(counts[1].replace(/,/g, '')) : 0,
      startDate: '',
      endDate: '',
      createdAt: now,
      updatedAt: now,
      dataSource: 'list',
      categoryEvidence: resolved.evidence,
      categoryConfidence: resolved.confidence,
      categoryRuleVersion: resolved.ruleVersion,
    });
  });

  const campaigns = [...collected.values()];
  await enrichDetails(campaigns);
  const normalizedKeyword = text(keyword);
  if (!normalizedKeyword) return campaigns;
  return campaigns
    .filter(campaign => matchesBlogLabKeyword(campaign, normalizedKeyword))
    .map(campaign => ({ ...campaign, searchKeywords: `,${normalizedKeyword},` }));
}
