import axios from 'axios';
import * as cheerio from 'cheerio';
import type { Campaign } from '../../db';
import { resolveCampaignCategory } from '../../category_classifier';
import { detectPlatform, HEADERS, inferCampaignLocation } from '../../scraper-utils';

const BASE_URL = 'https://www.reviewus.co.kr';
const text = (value: string) => value.replace(/\s+/g, ' ').trim();

type ReviewUsDetail = Pick<Campaign, 'endDate' | 'description' | 'mission' | 'applyCount' | 'limitCount'>;

function absoluteUrl(value: string): string {
  if (!value) return '';
  if (value.startsWith('//')) return `https:${value}`;
  if (value.startsWith('http')) return value;
  return `${BASE_URL}/${value.replace(/^\.\//, '').replace(/^\//, '')}`;
}

/** Converts only a public application-period end date; rolling periods remain unavailable. */
export function parseReviewUsDeadline(value: string, now = new Date()): string {
  const matched = text(value).match(/(\d{1,2})\s*[./월-]\s*(\d{1,2})\s*(?:\([^)]*\))?\s*[~～–—-]\s*(\d{1,2})\s*[./월-]\s*(\d{1,2})/);
  if (!matched) return '';
  const [, startMonth, , endMonth, endDay] = matched;
  const month = Number(endMonth);
  const day = Number(endDay);
  if (month < 1 || month > 12 || day < 1 || day > 31) return '';
  let year = now.getFullYear();
  if (month < Number(startMonth) || month < now.getMonth() + 1 - 6) year += 1;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function parseReviewUsDetail(html: string, now = new Date()): ReviewUsDetail {
  const $ = cheerio.load(html);
  const fields = $('.basic_form li');
  const field = (label: string) => text(fields.filter((_, element) => text($(element).find('.tit_basic').first().text()) === label).first().find('.content').first().text());
  const counts = text($('.item_num').first().text()).match(/신청\s*([\d,]+)\s*\/\s*모집\s*([\d,]+)/);
  const schedule = text($('.review_step_wrap .step').filter((_, element) => text($(element).find('em').text()) === '리뷰어 신청기간').first().find('b').text());
  return {
    endDate: parseReviewUsDeadline(schedule, now),
    description: field('제공내역'),
    mission: field('리뷰미션'),
    applyCount: counts ? Number(counts[1].replace(/,/g, '')) : 0,
    limitCount: counts ? Number(counts[2].replace(/,/g, '')) : 0,
  };
}

async function enrichDetails(campaigns: Campaign[]): Promise<void> {
  await Promise.all(campaigns.map(async campaign => {
    try {
      const response = await axios.get(campaign.campaignUrl, { headers: HEADERS, timeout: 8_000 });
      const facts = parseReviewUsDetail(String(response.data || ''));
      if (facts.endDate) campaign.endDate = facts.endDate;
      if (facts.description) campaign.description = facts.description;
      if (facts.mission) campaign.mission = facts.mission;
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
      console.warn(`[Parallel-Crawl] 리뷰어스 상세 ${campaign.id} skipped:`, error instanceof Error ? error.message : String(error));
    }
  }));
}

export async function scrape(keyword: string): Promise<Campaign[]> {
  const response = await axios.get(`${BASE_URL}/review_campaign_list.php`, { headers: HEADERS, timeout: 10_000 });
  const $ = cheerio.load(String(response.data || ''));
  const now = new Date().toISOString();
  const collected = new Map<string, Campaign>();

  $('.item_box_list > ul > li .box').each((_, element) => {
    const card = $(element);
    const href = card.find('a[href*="review_campaign.php?cp_id="]').first().attr('href') || '';
    const sourceId = href.match(/[?&]cp_id=(\d+)/)?.[1] || '';
    const title = text(card.find('.it_name').first().text());
    if (!sourceId || !title || /모집마감/.test(text(card.text()))) return;
    const description = text(card.find('.it_description').first().text());
    const platformText = card.find('.sns_info span').map((__, badge) => text($(badge).text())).get().join(' ');
    const recruitmentType = text(card.find('.option2').text());
    const countText = text(card.find('.option').text());
    const counts = countText.match(/신청\s*([\d,]+)\s*\/\s*모집\s*([\d,]+)/);
    const platform = detectPlatform(platformText, platformText);
    const location = /배송|제품/.test(recruitmentType) ? '재택' : inferCampaignLocation(title, description, platform);
    const resolved = resolveCampaignCategory({ title, description, dataSource: 'list' });
    const id = `reviewus-${sourceId}`;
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
      targetSite: '리뷰어스',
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
  const normalizedKeyword = text(keyword).toLowerCase();
  return normalizedKeyword
    ? campaigns.filter(campaign => text(`${campaign.title} ${campaign.description} ${campaign.mission || ''} ${campaign.location || ''}`).toLowerCase().includes(normalizedKeyword))
    : campaigns;
}
