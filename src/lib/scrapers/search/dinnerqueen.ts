import type { Campaign } from '../../db';
import axios from 'axios';
import * as cheerio from 'cheerio';
import { scrapeDetailBenefit } from '../../detail-scraper';
import { HEADERS, parseDdayToDate, parseCountText, detectPlatform } from '../../scraper-utils';
import { resolveCampaignCategory } from '../../category_classifier';

const DINNER_QUEEN_PROVINCE_LABEL = /^(?:서울|경기|인천|부산|대구|대전|광주|울산|강원|제주|충북|충남|전북|전남|경북|경남|세종)$/;
const DINNER_QUEEN_NON_LOCATION = /^(?:릴스|클립|블로그|인스타그램|유튜브|기자단|배송|구매평|체험단)$/;
const DINNER_QUEEN_DISTRICT_LABEL = /^[가-힣]{2,}(?:구|군|시|동|읍|면)$/;

/** DinnerQueen places arbitrary labels in title brackets; retain only a real region label. */
export function extractDinnerQueenLocation(title: string, badgesText = ''): string | undefined {
  if (badgesText.includes('배송')) return undefined;
  const candidate = title.match(/\[([^\]]+)\]/)?.[1]?.trim().replace(/[\/|]+/g, ' ').replace(/\s+/g, ' ');
  if (!candidate || DINNER_QUEEN_NON_LOCATION.test(candidate)) return undefined;
  // Province labels are valid alone. A two-part label also covers cities that
  // are conventionally written without their province (for example 청주 청원),
  // while a single unqualified word remains a product/brand label.
  return DINNER_QUEEN_PROVINCE_LABEL.test(candidate) || DINNER_QUEEN_DISTRICT_LABEL.test(candidate) || candidate.includes(' ') ? candidate : undefined;
}

export async function scrape(keyword: string): Promise<Campaign[]> {
const collected: Campaign[] = [];
const now = new Date();
const encodedKeyword = encodeURIComponent(keyword);
await (async () => {
      try {
        const dqItems: any[] = [];
        const seenIds = new Set<string>();
        const listUrls = ['new', 'hot'].map(order => `https://dinnerqueen.net/taste?query=${encodedKeyword}&order=${order}`);

        for (const dqUrl of listUrls) {
          const response = await axios.get(dqUrl, { headers: HEADERS, timeout: 5000 });
          const $ = cheerio.load(response.data);
          $('.qz-dq-card').each((index, element) => {
          const linkEl = $(element).find('.qz-dq-card__link');
          const rawTitle = linkEl.attr('title') || '';
          const title = rawTitle.replace(/신청하기$/, '').replace(/보러가기$/, '').trim();
          const campaignUrl = linkEl.attr('href') || '';
          const imgEl = $(element).find('.qz-dq-card__link__img img');
          const imageUrl = imgEl.attr('src') || '';
          // Current cards publish the application deadline as "N일 남음" in
          // the countdown row. The old selector targeted a retired layout.
          const ddayText = $(element).find('.qz-dq-card__countdown-row > p strong').first().text().trim()
            || $(element).find('.layer-primary p.qz-caption-kr--line strong').first().text().trim();
          const endDate = parseDdayToDate(ddayText);
          const badgesText = $(element).find('.qz-wrap').text();
          const platform = detectPlatform(title, badgesText);
          const applyText = $(element).find('.apply_badge .qz-caption-kr').text().trim()
            || $(element).text().replace(/\s+/g, ' ').trim();
          const { applyCount, limitCount } = parseCountText(applyText);
          
          const location = extractDinnerQueenLocation(title, badgesText);

          const initialResolution = resolveCampaignCategory({ title, description: badgesText, dataSource: 'list' });

          if (title && campaignUrl) {
            const fullUrl = campaignUrl.startsWith('http') ? campaignUrl : `https://dinnerqueen.net${campaignUrl}`;
            const dqId = fullUrl.split('/').pop() || fullUrl.replace(/[^0-9]/g, '');
            const id = `dq-${dqId}`;
            if (seenIds.has(id)) return;
            seenIds.add(id);

            const descText = $(element).find('.qz-caption-kr.color-placeholder.ellipsis').text().trim().replace(/\s+/g, ' ');
            const cleanDesc = (descText && descText !== title) ? descText : title.replace(/^\[[^\]]+\]\s*/, '').trim() + ' 체험 혜택';

            dqItems.push({
              id, title, description: cleanDesc, platform, category: initialResolution.category, location, campaignUrl: fullUrl,
              imageUrl, targetSite: '디너의여왕', limitCount, applyCount,
              startDate: now.toISOString().split('T')[0], endDate,
              createdAt: now.toISOString(), updatedAt: now.toISOString(),
              searchKeywords: `,${keyword},`,
              categoryEvidence: initialResolution.evidence,
              categoryConfidence: initialResolution.confidence,
              categoryRuleVersion: initialResolution.ruleVersion,
            });
          }
          });
        }

        // Upstream becomes unstable when every detail page is requested at
        // once. Small parallel batches keep the list response predictable.
        for (let offset = 0; offset < dqItems.length; offset += 5) {
          const chunk = dqItems.slice(offset, offset + 5);
          await Promise.all(chunk.map(async (item) => {
            const realBenefit = await scrapeDetailBenefit(item.campaignUrl, '디너의여왕');
            if (realBenefit && realBenefit !== item.title) {
              item.description = realBenefit;
              const detailResolution = resolveCampaignCategory({ title: item.title, description: realBenefit, dataSource: 'detail' });
              item.category = detailResolution.category;
              item.categoryEvidence = detailResolution.evidence;
              item.categoryConfidence = detailResolution.confidence;
              item.categoryRuleVersion = detailResolution.ruleVersion;
              item.dataSource = 'detail';
            }
          }));
          collected.push(...chunk);
        }
      } catch (err: any) {
        console.error('[Parallel-Crawl] 디너의여왕 failed:', err.message);
      }
    })();
return collected;
}
