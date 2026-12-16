import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import axios from 'axios';
import type { Campaign } from '../../src/lib/db';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'viral-regression-'));
process.env.SESSION_SECRET = 'test-session-secret-with-at-least-32-characters';
process.env.APP_ORIGIN = 'http://localhost:3000';

// Load only after configuring the isolated database. No production snapshots or APIs are touched.
test('regression suite', async t => {
  const db = await import('../../src/lib/db');
  const auth = await import('../../src/lib/auth');
  const { GET: campaigns } = await import('../../src/app/api/campaigns/route');
  const { GET: detail } = await import('../../src/app/api/campaign-detail/route');
  const { POST: sync } = await import('../../src/app/api/sync/route');
  const { POST: session } = await import('../../src/app/api/auth/session/route');
  const { POST: bookmark } = await import('../../src/app/api/user/bookmark/route');
  const { koreanDate, deadlineFromText } = await import('../../src/lib/campaign-values');
  const { estimateInitialMonthlyPosts, summarizeBlogSample, summarizeAvailableMonthlyPosts } = await import('../../src/lib/blog-stats');
  const { classifyCampaignCategory, resolveCampaignCategory, CATEGORY_RULE_VERSION } = await import('../../src/lib/category_classifier');
  const { detectCategory } = await import('../../src/lib/crawler-core');
  const { buildCompositeKeywordHints, calculateRecommendationScore, isDirectKeywordMatch, isPrecisionRelatedKeyword, normalizeKeywordQuery } = await import('../../src/lib/keyword-engine');
  const { inferCampaignLocation, parseCountText } = await import('../../src/lib/scraper-utils');
  const { extractPublicAddress } = await import('../../src/lib/geocoding');
  const { preferredRegionQuery } = await import('../../src/lib/region-centers');
  const { assessSourceQuality } = await import('../../src/lib/source-quality');
  const { classifyCampaignShadow } = await import('../../src/lib/category-engine');
  const { ensureFilterValue, hasAllFilterValues, toggleFilterGroup, toggleFilterValue, toggleScopedLocation, selectProvinceLocation } = await import('../../src/lib/filter-selection');
  const { parseCloudReviewDetail, parseCloudReviewMainImage, extractCloudReviewSourceCategory } = await import('../../src/lib/scrapers/search/cloudreview');
  const { parseReviewPlaceDeadline, parseReviewPlaceApplicantCounts, cleanReviewPlaceTitle, parseReviewPlaceBenefit } = await import('../../src/lib/scrapers/06_reviewplace');
  const { extractAssaViewCategoryContext, parseAssaViewDeadline, resolveAssaViewDetailCategory } = await import('../../src/lib/scrapers/search/assaview_pages');
  const { parseComeToPlayDeadline } = await import('../../src/lib/scrapers/search/cometoplay');
  const { extractDinnerQueenLocation } = await import('../../src/lib/scrapers/search/dinnerqueen');
  const { detectIngramPlatform, parseIngramDeadline, parseIngramDetail } = await import('../../src/lib/scrapers/search/ingram');
  const { detectBlogLabPlatform, matchesBlogLabKeyword, parseBlogLabDeadline, parseBlogLabDetail } = await import('../../src/lib/scrapers/search/bloglab');
  const { parseHukiDeadline, parseHukiDetail, inferHukiLocation, extractHukiDetailLocation } = await import('../../src/lib/scrapers/search/huki');
  const { detectPavlovuPlatform, inferPavlovuLocation, parsePavlovuDeadline, parsePavlovuDetail, resolvePavlovuCategory } = await import('../../src/lib/scrapers/search/pavlovu');
  const { parseReviewUsDeadline, parseReviewUsDetail } = await import('../../src/lib/scrapers/search/reviewus');
  const { cheheominDate, detectCheheominPlatform } = await import('../../src/lib/scrapers/search/cheheomin');
  const { selectRingbleDeadlineEnrichment } = await import('../../src/lib/scrapers/search/ringble_categories');
  const { requireMibleSession } = await import('../../src/lib/scrapers/search/mible');
  const { cancelFilterCrawl, filterCrawlKey, getKeywordCrawlStatus, hasDetailedFilters, planFilterCrawl, reserveFilterCrawl, reserveKeywordCrawl } = await import('../../src/lib/crawl-jobs');
  const { isCampaignKeywordMatch, KEYWORD_SEARCH_SITES, MAINTAINED_CRAWLER_SITES, sourceBackoffRemaining } = await import('../../src/lib/crawler-parallel');
  const fixture = (id: string, changes: Partial<Campaign> = {}): Campaign => ({ id, title: `캠페인 ${id}`, description: '식사권', platform: 'blog', category: 'food', location: '서울 중구', targetSite: '레뷰', campaignUrl: `https://www.revu.net/campaign/${id}`, imageUrl: '', applyCount: 1, limitCount: 5, endDate: '2099-12-31', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...changes });
  await t.test('source quality warns on structural regressions but tolerates optional fields', () => {
    const healthy = assessSourceQuality([fixture('one', { endDate: '', location: undefined }), fixture('two', { mission: '' })], 20);
    assert.deepEqual(healthy.warnings, ['volume drop: 20 -> 2']);
    const broken = assessSourceQuality([fixture('same'), fixture('same', { campaignUrl: '' })], 0);
    assert.deepEqual(broken.warnings, ['duplicate IDs: 1', 'invalid core fields: 1']);
  });
  await t.test('shadow category engine keeps a primary category separate from tags', () => {
    assert.deepEqual(classifyCampaignShadow({ title: '반려견 동반 젤라또 카페', description: '방문 체험', mission: '인스타 릴스 작성' }), {
      category: 'food-cafe', parent: 'food', tags: ['방문', '반려동물', '인스타그램'], score: 0.76, reasons: ['list-text'], version: 'shadow-v3',
    });
  });
  await t.test('shadow category engine retains a safe legacy category when source evidence is absent', () => {
    assert.deepEqual(classifyCampaignShadow({ title: '브랜드명 체험', legacyCategory: 'food' }), {
      category: 'food', parent: 'food', tags: [], score: 0.2, reasons: ['legacy'], version: 'shadow-v3',
    });
    assert.deepEqual(classifyCampaignShadow({ title: '브랜드명 체험', legacyCategory: 'beauty-hair' }), {
      category: 'beauty-salon', parent: 'beauty', tags: [], score: 0.2, reasons: ['legacy'], version: 'shadow-v3',
    });
  });
  await t.test('shadow category engine does not let noisy detail text override the campaign title', () => {
    assert.deepEqual(classifyCampaignShadow({ title: '하트 목걸이 체험', description: '병원 체험 안내가 포함된 공통 문구', dataSource: 'detail' }), {
      category: 'fashion-accessory', parent: 'life', tags: [], score: 0.76, reasons: ['list-text'], version: 'shadow-v3',
    });
    assert.deepEqual(classifyCampaignShadow({ title: '브랜드 체험', description: '병원 진료 체험', dataSource: 'detail' }), {
      category: 'health-medical', parent: 'beauty', tags: [], score: 0.76, reasons: ['list-text'], version: 'shadow-v3',
    });
  });
  const rows = Array.from({ length: 350 }, (_, i) => fixture(`campaign-${String(i).padStart(3, '0')}`));
  rows.push(fixture('expired', { endDate: '2020-01-01' }), fixture('unknown-current', { endDate: '', updatedAt: new Date().toISOString() }), fixture('unknown-stale', { endDate: '', updatedAt: '2020-01-01T00:00:00Z' }), fixture('busan', { location: '부산 중구' }), fixture('negative', { description: '치킨 제외' }), fixture('no-limit', { limitCount: 0, applyCount: 1000 }), fixture('percent', { title: '할인 50%' }), fixture('tagged-keyword', { title: '제목에 없는 공고', description: '혜택 안내', searchKeywords: ',겨울코트,' }), fixture('tagged-similar', { title: '제목에 없는 다른 공고', description: '혜택 안내', searchKeywords: ',겨울코트니,' }));
  await db.insertOrUpdateCampaigns(rows);
  await t.test('trending keywords remain visible before organic search logs accumulate', async () => {
    const initial = await db.getTrendingKeywords();
    assert.equal(initial.length, 10);
    assert.equal(new Set(initial.map(item => item.word)).size, 10);
    assert.ok(initial.every(item => item.count === 0));

    await db.logSearchQuery('신규인기검색어');
    await db.logSearchQuery('신규인기검색어');
    const ranked = await db.getTrendingKeywords();
    assert.deepEqual(ranked[0], { word: '신규인기검색어', count: 2 });
    assert.equal(ranked.length, 10);
  });
  await t.test('source health retains the latest result for each source', async () => {
    await db.logCrawling('테스트 출처', 'FAILED', 0, 'temporary upstream error');
    await db.logCrawling('테스트 출처', 'SUCCESS', 12);
    const health = await db.getCrawlingHealth();
    assert.deepEqual(health.find(item => item.targetSite === '테스트 출처'), {
      targetSite: '테스트 출처', status: 'SUCCESS', collectedCount: 12, errorMessage: null,
      executedAt: health.find(item => item.targetSite === '테스트 출처')?.executedAt,
    });
  });
  await t.test('keyword crawl audits retain source-level match evidence', async () => {
    await db.logKeywordCrawl('동기화점검', [
      { targetSite: '정상 출처', status: 'SUCCESS', collectedCount: 4, matchedCount: 2, durationMs: 120 },
      { targetSite: '실패 출처', status: 'FAILED', collectedCount: 0, matchedCount: 0, durationMs: 80, errorMessage: 'upstream blocked' },
    ]);
    const audit = await db.getLatestKeywordCrawlAudit('동기화점검');
    assert.deepEqual(audit.map(item => [item.targetSite, item.status, item.collectedCount, item.matchedCount]), [
      ['실패 출처', 'FAILED', 0, 0], ['정상 출처', 'SUCCESS', 4, 2],
    ]);
    const coverage = await db.getKeywordSourceCoverage();
    assert.deepEqual(coverage.find(item => item.targetSite === '정상 출처') && {
      totalRuns: coverage.find(item => item.targetSite === '정상 출처')?.totalRuns,
      successRuns: coverage.find(item => item.targetSite === '정상 출처')?.successRuns,
      matchingRuns: coverage.find(item => item.targetSite === '정상 출처')?.matchingRuns,
      matchedCount: coverage.find(item => item.targetSite === '정상 출처')?.matchedCount,
    }, { totalRuns: 1, successRuns: 1, matchingRuns: 1, matchedCount: 2 });
  });
  await t.test('expired campaigns retain their original deadline and are excluded', async () => {
    assert.equal((await db.getCampaignById('expired'))?.endDate, '2020-01-01');
    assert.equal((await db.queryCampaigns({})).some(c => c.id === 'expired'), false);
  });
  await t.test('currently observed listings without a published deadline remain visible briefly', async () => {
    assert.equal((await db.queryCampaigns({})).some(c => c.id === 'unknown-current'), true);
    assert.equal((await db.queryCampaigns({})).some(c => c.id === 'unknown-stale'), false);
  });
  await t.test('pagination reaches results after 300 and reports full count', async () => {
    const first = await (await campaigns(new NextRequest('http://localhost:3000/api/campaigns?crawl=false&limit=300'))).json();
    assert.equal(first.data.length, 300);
    assert.equal(first.totalCount, rows.length - 2);
    const last = await (await campaigns(new NextRequest('http://localhost:3000/api/campaigns?crawl=false&offset=300&limit=300'))).json();
    assert.equal(last.data.length, first.totalCount - 300);
    assert.equal(last.nextOffset, null);
    assert.equal(new Set([...first.data, ...last.data].map(c => c.id)).size, first.totalCount);
    assert.equal((await campaigns(new NextRequest('http://localhost:3000/api/campaigns?limit=-1'))).status, 400);
  });
  await t.test('SQLite and memory engines match on filters, expiry, and zero-limit sorting', async () => {
    for (const filters of [{}, { location: '서울 중구' }, { search: '치킨' }, { search: '겨울코트' }, { search: '%' }, { search: '_' }, { sortBy: 'popular' }, { type: 'visit' }, { type: 'delivery' }]) {
      const sql = await db.queryCampaigns(filters);
      process.env.VERCEL = '1';
      (globalThis as typeof globalThis & { memoryCampaigns: Campaign[] }).memoryCampaigns = structuredClone(rows);
      try { assert.deepEqual((await db.queryCampaigns(filters)).map(c => c.id), sql.map(c => c.id)); }
      finally { delete process.env.VERCEL; }
    }
  });
  await t.test('on-demand search tags are exact searchable terms in both database engines', async () => {
    const sql = await db.queryCampaigns({ search: '겨울코트' });
    assert.equal(sql.some(campaign => campaign.id === 'tagged-keyword'), true);
    assert.equal(sql.some(campaign => campaign.id === 'tagged-similar'), false);
    process.env.VERCEL = '1';
    (globalThis as typeof globalThis & { memoryCampaigns: Campaign[] }).memoryCampaigns = structuredClone(rows);
    try {
      const memory = await db.queryCampaigns({ search: '겨울코트' });
      assert.equal(memory.some(campaign => campaign.id === 'tagged-keyword'), true);
      assert.equal(memory.some(campaign => campaign.id === 'tagged-similar'), false);
    } finally { delete process.env.VERCEL; }
  });
  await t.test('source collection reports matching records separately from generic listings', () => {
    assert.equal(isCampaignKeywordMatch(fixture('matched', { title: '겨울코트 체험' }), '겨울코트'), true);
    assert.equal(isCampaignKeywordMatch(fixture('tagged', { title: '제목에 없는 공고', searchKeywords: ',겨울코트,' }), '겨울코트'), true);
    assert.equal(isCampaignKeywordMatch(fixture('generic', { title: '일반 공고', description: '혜택 안내' }), '겨울코트'), false);
    assert.equal(MAINTAINED_CRAWLER_SITES.includes('링블'), true);
    assert.equal(KEYWORD_SEARCH_SITES.includes('링블'), false);
  });
  await t.test('Mible never reports an unauthenticated crawler as an empty source', () => {
    assert.throws(() => requireMibleSession(''), /approved crawler session/);
    assert.equal(requireMibleSession('approved-session'), 'approved-session');
  });
  await t.test('failed sources pause retries only within the bounded backoff window', () => {
    const now = Date.parse('2026-12-02T00:00:00.000Z');
    assert.equal(sourceBackoffRemaining('FAILED', '2026-12-01T23:00:00.000Z', now), 5 * 60 * 60_000);
    assert.equal(sourceBackoffRemaining('SUCCESS', '2026-12-01T23:00:00.000Z', now), 0);
    assert.equal(sourceBackoffRemaining('FAILED', '2026-12-01T12:00:00.000Z', now), 0);
  });
  await t.test('legacy general categories stay visible under the 기타 filter until normalisation finishes', async () => {
    await db.insertOrUpdateCampaigns([fixture('legacy-general', { title: '분류 근거 없음', description: '', category: 'general' })]);
    const other = await db.queryCampaigns({ category: 'etc' });
    assert.equal(other.some(campaign => campaign.id === 'legacy-general'), true);
    assert.equal(db.CATEGORY_GROUP_MAP.etc.includes('general'), true);
  });
  await t.test('known categories cannot remain under 기타 after any source upsert', async () => {
    await db.insertOrUpdateCampaigns([
      fixture('legacy-chinese', { title: '마라탕 식사권', description: '', category: 'etc' }),
      fixture('legacy-salon', { title: '헤어 염색 체험', description: '', category: 'general' }),
    ]);
    assert.equal((await db.getCampaignById('legacy-chinese'))?.category, 'food-chinese');
    assert.equal((await db.getCampaignById('legacy-salon'))?.category, 'beauty-salon');
    const other = await db.queryCampaigns({ category: 'etc' });
    assert.equal(other.some(campaign => ['legacy-chinese', 'legacy-salon'].includes(campaign.id)), false);
  });
  await t.test('multi-select filters OR within a group and AND across groups', async () => {
    await db.insertOrUpdateCampaigns([
      fixture('multi-food-visit', { category: 'food-korean', platform: 'blog', location: '서울 강남구', targetSite: '레뷰', title: '방문 한식' }),
      fixture('multi-beauty-delivery', { category: 'beauty-salon', platform: 'instagram', location: '경기 수원시', targetSite: '리뷰노트', title: '배송 헤어 제품', description: '택배 제공' }),
      fixture('multi-unmatched', { category: 'culture', platform: 'youtube', location: '부산 중구', targetSite: '미블', title: '방문 공연' }),
    ]);
    const union = await db.queryCampaigns({ category: ['food-korean', 'beauty-salon'], platform: 'blog,instagram', location: ['서울', '경기'], targetSite: ['레뷰', '리뷰노트'] });
    assert.deepEqual(union.filter(c => c.id.startsWith('multi-')).map(c => c.id).sort(), ['multi-beauty-delivery', 'multi-food-visit']);
    const intersection = await db.queryCampaigns({ category: 'food-korean,beauty-salon', platform: 'instagram', type: ['visit', 'delivery'], targetSite: '리뷰노트,레뷰' });
    assert.deepEqual(intersection.filter(c => c.id.startsWith('multi-')).map(c => c.id), ['multi-beauty-delivery']);
    const response = await (await campaigns(new NextRequest('http://localhost:3000/api/campaigns?crawl=false&category=food-korean&category=beauty-salon&platform=blog,instagram&targetSite=%EB%A0%88%EB%B7%B0&targetSite=%EB%A6%AC%EB%B7%B0%EB%85%B8%ED%8A%B8'))).json();
    assert.ok(response.data.some((c: Campaign) => c.id === 'multi-food-visit'));
    assert.ok(response.data.some((c: Campaign) => c.id === 'multi-beauty-delivery'));
  });
  await t.test('category group selection completes and clears only its own visible categories', async () => {
    const food = ['food-korean', 'food-western', 'food-japanese', 'food-chinese', 'food-cafe', 'food-pub', 'food-snack', 'food-meat', 'food-omakase'];
    const selected = toggleFilterGroup('beauty-salon,food-korean', food);
    assert.equal(hasAllFilterValues(selected, food), true);
    assert.equal(selected.split(',').includes('beauty-salon'), true);

    const cleared = toggleFilterGroup(selected, food);
    assert.equal(cleared, 'beauty-salon');
    assert.equal(hasAllFilterValues(cleared, food), false);

    const foodOnly = toggleFilterGroup('all', food);
    const results = await db.queryCampaigns({ category: foodOnly });
    assert.equal(results.some(campaign => campaign.id === 'multi-food-visit'), true);
    assert.equal(results.some(campaign => campaign.id === 'multi-beauty-delivery'), false);
  });
  await t.test('province 전체 confirms an existing region selection instead of clearing it', () => {
    const selectedGyeonggi = toggleFilterValue('all', '경기');
    assert.equal(selectedGyeonggi, '경기');
    assert.equal(ensureFilterValue(selectedGyeonggi, '경기'), '경기');
    assert.equal(ensureFilterValue(selectedGyeonggi, '서울'), '경기,서울');
  });
  await t.test('district selection replaces only its province-wide location filter', () => {
    const selectedSeoul = toggleScopedLocation('경기,서울', '서울');
    assert.equal(selectedSeoul, '경기');

    const gangnam = toggleScopedLocation('경기,서울', '서울', '강남구');
    assert.equal(gangnam, '경기,서울 강남구');

    const gangnamAndMapo = toggleScopedLocation(gangnam, '서울', '마포구');
    assert.equal(gangnamAndMapo, '경기,서울 강남구,서울 마포구');

    const wholeSeoul = selectProvinceLocation(gangnamAndMapo, '서울');
    assert.equal(wholeSeoul, '경기,서울');
  });
  await t.test('all province selections keep their scope when a district is selected', () => {
    const representativeDistricts: Record<string, string> = {
      서울: '강남구', 경기: '수원시', 인천: '남동구', 부산: '해운대구', 대구: '수성구',
      대전: '유성구', 광주: '광산구', 울산: '남구', 강원: '강릉시', 충북: '청주시',
      충남: '천안시', 전북: '전주시', 전남: '여수시', 경북: '포항시', 경남: '창원시',
      제주: '제주시', 세종: '세종특별자치시',
    };

    for (const [sido, sigungu] of Object.entries(representativeDistricts)) {
      const selection = toggleScopedLocation(`경기,${sido}`, sido, sigungu);
      const selected = selection.split(',');
      assert.equal(selected.includes(sido), false, `${sido} must not remain as a province-wide filter`);
      assert.equal(selected.includes(`${sido} ${sigungu}`), true);
      if (sido !== '경기') assert.equal(selected.includes('경기'), true);
    }
  });
  await t.test('short district names do not match neighbouring districts by one character', async () => {
    await db.insertOrUpdateCampaigns([
      fixture('seoul-junggu', { location: '서울 중구' }),
      fixture('seoul-jungrang', { location: '서울 중랑구' }),
      fixture('daegu-seogu', { location: '대구 서구' }),
      fixture('daegu-dalseo', { location: '대구 달서구' }),
    ]);
    assert.deepEqual((await db.queryCampaigns({ location: '서울 중구' })).filter(c => c.id.startsWith('seoul-')).map(c => c.id), ['seoul-junggu']);
    assert.deepEqual((await db.queryCampaigns({ location: '대구 서구' })).filter(c => c.id.startsWith('daegu-')).map(c => c.id), ['daegu-seogu']);
  });
  await t.test('concurrent upserts serialize transactions and preserve known deadlines', async () => {
    await Promise.all(Array.from({ length: 10 }, (_, i) => db.insertOrUpdateCampaigns([fixture(`concurrent-${i}`)])));
    await db.insertOrUpdateCampaigns([fixture('concurrent-0', { endDate: '' })]);
    assert.equal((await db.getCampaignById('concurrent-0'))?.endDate, '2099-12-31');
  });
  await t.test('trending snapshot writes serialize with campaign upserts', async () => {
    await Promise.all([
      ...Array.from({ length: 8 }, (_, i) => db.insertOrUpdateCampaigns([fixture(`queue-${i}`)])),
      ...Array.from({ length: 8 }, () => db.getTrendingKeywordsWithChanges()),
    ]);
    assert.equal((await db.queryCampaigns({ search: 'queue-' })).length, 8);
  });
  await t.test('detail provenance is retained when a later list sync arrives', async () => {
    await db.insertOrUpdateCampaigns([fixture('provenance', { dataSource: 'detail' })]);
    await db.insertOrUpdateCampaigns([fixture('provenance', { dataSource: 'list' })]);
    assert.equal((await db.getCampaignById('provenance'))?.dataSource, 'detail');
  });
  await t.test('a weaker list category cannot replace a detail-backed category', async () => {
    await db.insertOrUpdateCampaigns([fixture('category-provenance', {
      title: '상호 미공개', description: '마라탕 이용권', category: 'food-chinese', dataSource: 'detail',
      categoryEvidence: 'detail-text', categoryConfidence: 'high',
    })]);
    await db.insertOrUpdateCampaigns([fixture('category-provenance', {
      title: '상호 미공개', description: '', category: 'food-restaurant', dataSource: 'list',
      categoryEvidence: 'title', categoryConfidence: 'low',
    })]);
    const saved = await db.getCampaignById('category-provenance');
    assert.equal(saved?.category, 'food-chinese');
    assert.equal(saved?.categoryEvidence, 'detail-text');
  });
  await t.test('list refresh cannot erase verified quota or location', async () => {
    await db.insertOrUpdateCampaigns([fixture('verified-fields', { location: '서울 강남구', limitCount: 8, applyCount: 12, dataSource: 'detail' })]);
    await db.insertOrUpdateCampaigns([fixture('verified-fields', { location: undefined, limitCount: 0, applyCount: 0, dataSource: 'list' })]);
    const saved = await db.getCampaignById('verified-fields');
    assert.equal(saved?.location, '서울 강남구');
    assert.equal(saved?.limitCount, 8);
    assert.equal(saved?.applyCount, 12);
  });
  await t.test('a missing thumbnail from a later sync does not erase a saved source image', async () => {
    await db.insertOrUpdateCampaigns([fixture('thumbnail', { imageUrl: 'https://images.example.com/original.jpg' })]);
    await db.insertOrUpdateCampaigns([fixture('thumbnail', { imageUrl: 'https://viral-re.co.kr/icon.png' })]);
    assert.equal((await db.getCampaignById('thumbnail'))?.imageUrl, 'https://images.example.com/original.jpg');
  });
  await t.test('sync fails closed and rejects malformed objects', async () => {
    const previousSyncSecret = process.env.SYNC_SECRET_KEY;
    const previousCronSecret = process.env.CRON_SECRET;
    const req = (body: unknown, token = '') => new NextRequest('http://localhost:3000/api/sync', { method: 'POST', headers: { authorization: token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    delete process.env.SYNC_SECRET_KEY;
    delete process.env.CRON_SECRET;
    try {
      assert.equal((await sync(req({ campaigns: [] }))).status, 503);
      process.env.SYNC_SECRET_KEY = 'test-only-sync-secret';
      assert.equal((await sync(req({ campaigns: [] }))).status, 401);
      assert.equal((await sync(req({ campaigns: [{ id: 'bad' }] }, 'Bearer test-only-sync-secret'))).status, 400);
      assert.equal((await sync(req({ campaigns: [fixture('synced')] }, 'Bearer test-only-sync-secret'))).status, 200);
    } finally {
      if (previousSyncSecret === undefined) delete process.env.SYNC_SECRET_KEY;
      else process.env.SYNC_SECRET_KEY = previousSyncSecret;
      if (previousCronSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = previousCronSecret;
    }
  });
  await t.test('client-supplied identities and tampered/expired sessions are rejected', async () => {
    assert.equal((await session()).status, 401);
    assert.equal(auth.verifyValue(auth.signValue({ sub: 'a', exp: Date.now() - 1 })), null);
    assert.equal(auth.verifyValue(auth.signValue({ sub: 'a', exp: Date.now() + 10000 }) + 'x'), null);
  });
  await t.test('bookmarks use signed identity and enforce same origin', async () => {
    await db.upsertUser({ id: 'owner', name: 'Owner', email: 'owner@example.com', provider: 'google', avatar: '' });
    const token = auth.signValue({ sub: 'owner', exp: Date.now() + 100000 });
    const req = (origin: string, cookie: string) => new NextRequest('http://localhost:3000/api/user/bookmark', { method: 'POST', headers: { origin, cookie }, body: JSON.stringify({ userId: 'victim', campaignId: 'campaign-000' }) });
    assert.equal((await bookmark(req('https://attacker.example', `viral_session=${token}`))).status, 403);
    assert.equal((await bookmark(req(process.env.APP_ORIGIN!, ''))).status, 401);
    assert.equal((await bookmark(req(process.env.APP_ORIGIN!, `viral_session=${token}`))).status, 200);
    assert.deepEqual(await db.getUserBookmarks('owner'), ['campaign-000']);
    assert.deepEqual(await db.getUserBookmarks('victim'), []);
  });
  await t.test('detail URL cannot overwrite a different campaign', async () => {
    const response = await detail(new NextRequest('http://localhost:3000/api/campaign-detail?id=campaign-000&url=https://www.revu.net/campaign/other'));
    assert.equal(response.status, 400);
    assert.equal((await db.getCampaignById('campaign-000'))?.description, '식사권');
  });
  await t.test('keyword jobs queue independently while duplicate keywords observe cooldown', async () => {
    assert.equal(reserveKeywordCrawl('없는검색어'), true);
    assert.equal(reserveKeywordCrawl('다른검색어'), true);
    assert.equal(reserveKeywordCrawl('없는검색어'), false);
    assert.equal(getKeywordCrawlStatus('다른검색어')?.status, 'queued');
    const statusResponse = await campaigns(new NextRequest('http://localhost:3000/api/campaigns?search=%EB%8B%A4%EB%A5%B8%EA%B2%80%EC%83%89%EC%96%B4&status=crawl&crawl=false'));
    assert.equal(statusResponse.status, 200);
    assert.equal((await statusResponse.json()).crawlStatus.status, 'queued');
  });
  await t.test('filter-only crawl keys are canonical and never run without a detailed condition', () => {
    assert.equal(hasDetailedFilters({}), false);
    assert.equal(hasDetailedFilters({ category: ['food-korean', 'food-cafe'] }), true);
    assert.equal(
      filterCrawlKey({ category: ['food-cafe', 'food-korean'], platform: 'blog,instagram' }),
      filterCrawlKey({ platform: ['instagram', 'blog'], category: 'food-korean,food-cafe' }),
    );
    assert.equal(reserveFilterCrawl({}), false);
    const filters = { category: 'food-korean', location: '서울 강남구' };
    assert.equal(reserveFilterCrawl(filters), true);
    assert.equal(reserveFilterCrawl({ location: '서울 강남구', category: 'food-korean' }), false);
    cancelFilterCrawl(filters);
    assert.equal(reserveKeywordCrawl('조건 수집 뒤 키워드 수집'), true);
  });
  await t.test('filter-only refresh chooses the requested source and respects source freshness', async () => {
    const filters = { targetSite: '리뷰플레이스', category: 'food-korean' };
    assert.deepEqual(await planFilterCrawl(filters), ['리뷰플레이스']);
    await db.logCrawling('리뷰플레이스', 'SUCCESS', 20);
    assert.deepEqual(await planFilterCrawl(filters), []);
  });
  await t.test('unknown deadlines and incomplete monthly samples are never fabricated', () => {
    assert.equal(koreanDate(new Date('2026-09-13T16:00:00Z')), '2026-09-14');
    assert.equal(deadlineFromText(''), '');
    assert.equal(deadlineFromText('D+2'), '');
    assert.equal(deadlineFromText('D-2', new Date('2026-09-13T16:00:00Z')), '2026-09-16');
    assert.equal(deadlineFromText('내일마감', new Date('2026-09-13T16:00:00Z')), '2026-09-15');
    assert.equal(deadlineFromText('오늘까지', new Date('2026-10-19T03:00:00Z')), '2026-10-19');
    assert.deepEqual(parseCountText('7일 남음 신청 25/2'), { applyCount: 25, limitCount: 2 });
    assert.equal(summarizeBlogSample(10000, [{ postdate: '20260914' }], new Date('2026-09-14')).monthlyPosts, null);
    assert.equal(summarizeBlogSample(1, [{ postdate: '20260914' }], new Date('2026-09-14')).monthlyPosts, 1);
    const lowerBound = summarizeAvailableMonthlyPosts(10000, [
      { postdate: '20260914' }, { postdate: '20260913' }, { postdate: '20260912' },
    ], new Date('2026-09-14'));
    assert.ok((lowerBound.monthlyPosts || 0) > 0);
    assert.equal(lowerBound.monthlyPostsIsLowerBound, false);
    assert.equal(lowerBound.monthlyPostsEstimated, true);
    assert.equal(lowerBound.monthlyPostsSampleDays, 3);

    const oneDaySample = summarizeAvailableMonthlyPosts(10000, Array.from({ length: 100 }, () => ({ postdate: '20260914' })), new Date('2026-09-14'));
    assert.ok((oneDaySample.monthlyPosts || 0) > 0);
    assert.notEqual(oneDaySample.monthlyPosts, 3000);
    assert.equal(oneDaySample.monthlyPostsSampleDays, 1);

    const weekSample = summarizeAvailableMonthlyPosts(10000, Array.from({ length: 100 }, (_, index) => ({ postdate: `202609${String(14 - (index % 7)).padStart(2, '0')}` })), new Date('2026-09-14'));
    assert.equal(weekSample.monthlyPosts, 429);
    assert.equal(weekSample.monthlyPostsEstimated, true);
    assert.notEqual(estimateInitialMonthlyPosts(16_500_000, 100, 1), estimateInitialMonthlyPosts(5_000_000, 100, 1));
  });
  await t.test('keyword separators are normalized before cache and upstream lookup', () => {
    assert.equal(normalizeKeywordQuery(' 노원+소고기맛집  '), '노원 소고기맛집');
    assert.equal(normalizeKeywordQuery('노원/소고기맛집_추천'), '노원 소고기맛집 추천');
    assert.deepEqual(buildCompositeKeywordHints('노원 소고기맛집'), ['노원 맛집', '노원 소고기']);
  });
  await t.test('related keyword rank favors relevance and source quality over raw volume alone', () => {
    const directAutocomplete = calculateRecommendationScore('삼겹살', '삼겹살 맛집', 1200, ['autocomplete']);
    const broadContext = calculateRecommendationScore('삼겹살', '음식 추천', 500000, ['context']);
    const directSearchAd = calculateRecommendationScore('삼겹살', '삼겹살 맛집', 1200, ['searchAd']);
    assert.ok(directAutocomplete > broadContext);
    assert.ok(directSearchAd > directAutocomplete);
    assert.equal(isDirectKeywordMatch('강남 맛집', '신세계 강남 맛집'), true);
    assert.equal(isDirectKeywordMatch('강남 맛집', '여수맛집'), false);
    assert.equal(isPrecisionRelatedKeyword('노원 곱창', '노원곱창맛집'), true);
    assert.equal(isPrecisionRelatedKeyword('노원 곱창', '곱창'), false);
    assert.equal(isPrecisionRelatedKeyword('노원 곱창', '노원'), false);
    assert.equal(isPrecisionRelatedKeyword('선크림', '겨울선크림'), true);
  });
  await t.test('generic campaign benefits never classify restaurants as travel', () => {
    const title = '[경북 포항] 고씨네 효자점';
    const benefit = '고씨네 시그니처 카레세트 6종 중 택1 + 닭튀김카레 체험권';
    assert.equal(classifyCampaignCategory(title, benefit), 'food-korean');
    assert.equal(detectCategory(title, benefit), 'food-korean');
    assert.equal(classifyCampaignCategory('제주 바다 투어', '관광 입장권'), 'travel');
    assert.equal(classifyCampaignCategory('새연교바다배낚시', '배낚시 1회 체험권'), 'travel');
    assert.equal(classifyCampaignCategory('위브온라탄공방', '원데이클래스 체험권'), 'hobby');
    assert.equal(classifyCampaignCategory('국립 미술관', '전시 입장권'), 'culture');
    assert.equal(classifyCampaignCategory('BMW 부산남구전시장', '포인트 지급'), 'etc');
    assert.equal(classifyCampaignCategory('멋짐 헬스&PT 마린시티점', 'PT 1회 체험권'), 'health-fitness');
    assert.equal(classifyCampaignCategory('노란꽃돼지 명촌점', '4만 5천원 체험권'), 'food-korean');
    assert.equal(classifyCampaignCategory('[경기 부천] 꾹스키친', '식사권'), 'food-restaurant');
    assert.equal(classifyCampaignCategory('[부산 금정] 스스키노 부산대점', '식사권'), 'food-restaurant');
  });
  await t.test('CloudReview detail keeps its published deadline and applicant counts', () => {
    const detail = parseCloudReviewDetail('캠페인 타입 배송형 모집 기간 26.09.07~26.09.21일 신청자 672/10', 'blog');
    assert.deepEqual(detail, { endDate: '2026-09-21', applyCount: 672, limitCount: 10, platform: 'blog', location: '재택' });
  });
  await t.test('CloudReview detail prefers the campaign artwork over a platform icon', () => {
    const html = '<img src="/static/new/image/insta_symbol.png"><img src="https://api.cloudreview.co.kr/file/17216/main_image/main.jpg">';
    assert.equal(parseCloudReviewMainImage(html), 'https://api.cloudreview.co.kr/file/17216/main_image/main.jpg');
  });
  await t.test('CloudReview published product tag becomes high-confidence source evidence', () => {
    const sourceCategory = extractCloudReviewSourceCategory('[식품] 흑돼지고추장주물럭 940g');
    assert.equal(sourceCategory, '식품');
    const resolved = resolveCampaignCategory({ title: '[식품] 흑돼지고추장주물럭 940g', rawCategories: [sourceCategory!], dataSource: 'list' });
    assert.equal(resolved.category, 'health-fresh');
    assert.equal(resolved.evidence, 'source-category');
    assert.equal(resolved.confidence, 'high');
  });
  await t.test('AssaView detail tags provide category context without using page navigation', () => {
    const context = extractAssaViewCategoryContext('<nav>#맛집</nav><section class="guide_background"><div class="info_box"><div class="head_text">해시태그</div><div class="inner_box">#광고 #니플패치 #니플밴드</div></div></section>');
    assert.equal(context.includes('#맛집'), false);
    assert.equal(classifyCampaignCategory('방탄꼭지', context), 'fashion-clothing');
    assert.equal(resolveAssaViewDetailCategory('방탄꼭지', '', context)?.category, 'fashion-clothing');
    assert.equal(resolveAssaViewDetailCategory('빨래집게', '', '호주 여행 추천')?.category, undefined);
    assert.equal(parseAssaViewDeadline('<dl><dd>모집기간</dd><dd>26년 09월 16일(수) ~ 26년 09월 22일(화)</dd></dl>'), '2026-09-22');
    assert.equal(parseAssaViewDeadline('<dl><dd>모집기간</dd><dd>선착순 모집 마감까지</dd></dl>'), '');
  });
  await t.test('ReviewPlace detail keeps its published recruitment end date', () => {
    const html = '<main>모집기간 09.16 ~ 09.28 리뷰어발표 09.29</main>';
    assert.equal(parseReviewPlaceDeadline(html, new Date('2026-09-16T00:00:00+09:00')), '2026-09-28');
  });
  await t.test('ReviewPlace detail keeps its published applicant and quota counts', () => {
    const html = '<li id="cmp_reviewer">신청한 리뷰어 <em id="cmp_curr_num">0/2</em></li>';
    assert.deepEqual(parseReviewPlaceApplicantCounts(html), { applyCount: 0, limitCount: 2 });
  });
  await t.test('category classifier keeps restaurant nationalities separate', () => {
    assert.equal(classifyCampaignCategory('성수 이탈리안 파스타', '2인 식사권'), 'food-western');
    assert.equal(classifyCampaignCategory('스시 오마카세', '식사권'), 'food-omakase');
    assert.equal(classifyCampaignCategory('마라탕 전문점', '3만원 이용권'), 'food-chinese');
    assert.equal(classifyCampaignCategory('한우 갈비 구이', '식사권'), 'food-meat');
    assert.equal(classifyCampaignCategory('떡볶이 분식', '2인 이용권'), 'food-snack');
    assert.equal(classifyCampaignCategory('자동차 엔진오일', '교환권'), 'life-auto');
    assert.equal(classifyCampaignCategory('체형 관리 프로그램', '관리 1회'), 'beauty-body');
    assert.equal(classifyCampaignCategory('상호 미공개', '5만원 식사권'), 'food-restaurant');
    assert.equal(classifyCampaignCategory('봉곡대구막창', '5만원 체험권 (2인 기준)'), 'food-meat');
    assert.equal(classifyCampaignCategory('신갈미추어탕생선국수', '3만원 체험권 (2인 기준)'), 'food-korean');
    assert.equal(classifyCampaignCategory('성원정양대창 광안본점', '모듬세트 제공'), 'food-meat');
    assert.equal(classifyCampaignCategory('남애갯마을코다리조림본점', '코다리 알탕 2인분'), 'food-korean');
    assert.equal(classifyCampaignCategory('태극신당', '1회 신점 상담'), 'service-fortune');
    assert.equal(classifyCampaignCategory('강남 한의원', '안면비대칭 진료상담'), 'health-medical');
    assert.equal(classifyCampaignCategory('스텐 원형 거름망', '[생활] 스텐 원형 거름망'), 'life-goods');
    assert.equal(classifyCampaignCategory('화이트 아이라이너', '[뷰티] 화이트 아이라이너'), 'beauty-cosmetics');
    assert.equal(classifyCampaignCategory('디어온', '공간대여 체험권'), 'hobby');
    assert.equal(classifyCampaignCategory('클럽하우스서울', '무화과 크림치즈 샌드위치 + 아메리카노'), 'food-western');
    assert.equal(classifyCampaignCategory('본동물메디컬센터', '반려견 검진'), 'pet');
    assert.equal(classifyCampaignCategory('한일의료기 전기장판', '더블 전기장판'), 'life-appliances');
    assert.equal(classifyCampaignCategory('신촌역 본죽 신촌세브란스병원점', '비빔밥과 죽 제공'), 'food-korean');
    assert.equal(classifyCampaignCategory('네이처헤어 상계백병원점', '커트 또는 펌 체험권'), 'beauty-salon');
    assert.equal(classifyCampaignCategory('다비치안경 건대병원사거리점', '안경테와 렌즈 제공'), 'fashion-accessory');
    assert.equal(classifyCampaignCategory('한일의료기 전기장판', '크림라떼 색상 전기장판'), 'life-appliances');
    assert.equal(classifyCampaignCategory('노바호-대마도 1박 2 패키지', '대마도 승선권'), 'travel');
    assert.equal(classifyCampaignCategory('멀티롤러장 고고랜드', '롤러장 2인 체험권'), 'hobby');
    assert.equal(classifyCampaignCategory('무인 옷가게', '1만원 이용권'), 'fashion-clothing');
    assert.equal(classifyCampaignCategory('두잉왓 볼륨 스타일링 매트 왁스', '스타일링 왁스'), 'beauty-cosmetics');
    assert.equal(classifyCampaignCategory('제주 곁 서울혼술바', '칵테일 2잔 제공'), 'food-pub');
    assert.equal(classifyCampaignCategory('프리미엄 EMS 다이어트 체험', '체성분 분석'), 'beauty-body');
    assert.equal(inferCampaignLocation('NEW [서울/서초] 헤어 체험', '', 'blog'), '서울 서초');
    assert.equal(inferCampaignLocation('[블로그/쿠팡] 주방용품', '', 'coupang'), '재택');
    assert.equal(extractPublicAddress('📍 방문 주소: 서울특별시 강남구 테헤란로 123 2층'), '서울특별시 강남구 테헤란로 123 2층');
    assert.equal(extractPublicAddress('방문 지역: 서울 강남구'), undefined);
    assert.equal(preferredRegionQuery('부산 해운대'), '부산 해운대');
    assert.equal(preferredRegionQuery('부산 서면/해운대', ['부산 해운대구']), '부산 해운대구');
    assert.equal(preferredRegionQuery('제주 제주'), '제주 제주시');
    assert.equal(preferredRegionQuery('제주시'), '제주 제주시');
    assert.equal(preferredRegionQuery('제주도'), '제주특별자치도');
    assert.equal(preferredRegionQuery('제주농장'), null);
    assert.equal(preferredRegionQuery('전국 배송'), null);
    assert.equal(extractDinnerQueenLocation('[부산 해운대] 해산물 맛집'), '부산 해운대');
    assert.equal(extractDinnerQueenLocation('[청주 청원] 은곡식당'), '청주 청원');
    assert.equal(extractDinnerQueenLocation('[강남구] 헤어살롱'), '강남구');
    assert.equal(extractDinnerQueenLocation('[제주물결] 손질 은갈치'), undefined);
    assert.equal(extractDinnerQueenLocation('[제주농장] 백도라지즙'), undefined);
    assert.equal(classifyCampaignCategory('부유방 림프순환 관리', '50분 관리 체험'), 'beauty-body');
    assert.equal(classifyCampaignCategory('어린이 스마트학습 영자신문', '3개월 이용권'), 'book');
    assert.equal(classifyCampaignCategory('라운데이 데일리 타올', '키친타월처럼 뜯고 행주처럼 사용'), 'life-goods');
    assert.equal(classifyCampaignCategory('원킬 피어싱', '25,000원 이용권'), 'beauty-salon');
    assert.equal(classifyCampaignCategory('우리끼리 파티룸', '8시간 이용권'), 'hobby');
    assert.equal(classifyCampaignCategory('키즈 여행 워크북', '교재 1권'), 'book');
    assert.equal(classifyCampaignCategory('그리즐리', '10만원 시술권 / 전시술 가능'), 'beauty-salon');
    assert.equal(classifyCampaignCategory('맛있는전시회', '3만원 체험권'), 'food-korean');
    assert.equal(classifyCampaignCategory('[실크에센스] 에이지제로', '실크 에센스'), 'beauty-cosmetics');
    assert.equal(classifyCampaignCategory('결이고은 본사', '웨딩관리'), 'beauty-spa');
    assert.equal(classifyCampaignCategory('BMW 분당전시장 김태우 딜러', '포인트 지급'), 'life-auto');
    assert.equal(classifyCampaignCategory('사랑이야기스튜디오', '증명사진, 우정사진, 프로필사진 중 택1'), 'hobby');
    assert.equal(classifyCampaignCategory('킹스맨테일러 평택점', '고급 맞춤 정장'), 'fashion-clothing');
    assert.equal(classifyCampaignCategory('랜드로버 부산전시장 이준서 딜러', '포인트 지급'), 'life-auto');
    assert.equal(classifyCampaignCategory('미니 분당전시장 한승헌 딜러', '포인트 지급'), 'life-auto');
    assert.equal(classifyCampaignCategory('보리향청국장', '메뉴 3만원 이용권'), 'food-korean');
    assert.equal(classifyCampaignCategory('에이지제로', '안티링클 바쿠치올 멀티 트리트먼트'), 'beauty-cosmetics');
    assert.equal(classifyCampaignCategory('홈앤다올', '스웨이드 버킷백'), 'fashion-accessory');
    assert.equal(classifyCampaignCategory('남도 생선구이', '3만원 체험권'), 'food-korean');
    assert.equal(classifyCampaignCategory('자갈치시락국', '씨락국 2그릇 체험권'), 'food-korean');
  });
  await t.test('OhMyBlog repeated application slots are collapsed only in search results', async () => {
    await db.insertOrUpdateCampaigns([
      fixture('ohmy-slot-a', { title: '동일 프로그램', targetSite: '오마이블로그', location: '서울 강남구', description: '짧은 제공 혜택', dataSource: 'list' }),
      fixture('ohmy-slot-b', { title: '동일 프로그램', targetSite: '오마이블로그', location: '서울 강남구', description: '더 자세한 제공 혜택과 이용 안내', dataSource: 'detail', updatedAt: '2026-02-01T00:00:00Z' }),
      fixture('other-source-same-title', { title: '동일 프로그램', targetSite: '다른 출처', location: '서울 강남구', description: '별도 캠페인' }),
    ]);
    const results = await db.queryCampaigns({ search: '동일 프로그램' });
    assert.deepEqual(results.map(campaign => campaign.id).sort(), ['ohmy-slot-b', 'other-source-same-title']);
    // Search-only dedupe must not delete the separately traceable source rows.
    assert.equal((await db.getCampaignById('ohmy-slot-a'))?.id, 'ohmy-slot-a');
  });
  await t.test('category resolution retains source taxonomy and never guesses a leaf from a broad source label', () => {
    const sourceChinese = resolveCampaignCategory({
      title: '상호 미공개', description: '3만원 이용권', rawCategories: ['맛집', '중식'], dataSource: 'api',
    });
    assert.deepEqual(sourceChinese, {
      category: 'food-chinese', sourceCategory: '맛집 > 중식', evidence: 'source-category', confidence: 'high', ruleVersion: CATEGORY_RULE_VERSION,
    });

    const broadFood = resolveCampaignCategory({
      title: '상호 미공개', description: '3만원 식사권', rawCategories: ['맛집'], dataSource: 'list',
    });
    assert.equal(broadFood.category, 'food-restaurant');
    assert.equal(broadFood.evidence, 'list-text');
    assert.equal(broadFood.confidence, 'medium');

    const titleOnly = resolveCampaignCategory({ title: '봉곡대구막창', dataSource: 'list' });
    assert.equal(titleOnly.category, 'food-meat');
    assert.equal(titleOnly.evidence, 'title');
    assert.equal(titleOnly.confidence, 'low');
  });
  await t.test('detail category filters do not expand into their parent category', () => {
    assert.deepEqual(db.CATEGORY_GROUP_MAP['food-meat'], ['food-meat']);
    assert.deepEqual(db.CATEGORY_GROUP_MAP['food-omakase'], ['food-omakase']);
    assert.deepEqual(db.CATEGORY_GROUP_MAP['beauty-body'], ['beauty-body']);
    assert.deepEqual(db.CATEGORY_GROUP_MAP['life-auto'], ['life-auto']);
    assert.deepEqual(db.CATEGORY_GROUP_MAP['health-medical'], ['health-medical']);
    assert.deepEqual(db.CATEGORY_GROUP_MAP['service-fortune'], ['service-fortune']);
    assert.ok(db.CATEGORY_GROUP_MAP.food.includes('food-meat'));
  });
  await t.test('ReviewPlace detail benefit is independent from its title', () => {
    assert.equal(parseReviewPlaceBenefit('<dl><dt>제공내역</dt><dd>5만원 상당 식사권</dd></dl>'), '5만원 상당 식사권');
  });
  await t.test('ReviewPlace card badges are excluded from the campaign title', () => {
    assert.equal(cleanReviewPlaceTitle('NEW [기자단] 폰가비 소개 1 / 20명+ 10,000P'), 'NEW [기자단] 폰가비 소개');
    assert.equal(cleanReviewPlaceTitle('NEW [쿠팡] 가글 오늘마감 10,000P'), 'NEW [쿠팡] 가글 10,000P');
  });
  await t.test('ComeToPlay detail keeps its published reviewer application end date', () => {
    const html = '<span><em>리뷰어 신청</em> 09.16 ~ 09.21</span><script>var austDay = new Date(1790002799000);</script>';
    assert.equal(parseComeToPlayDeadline(html, new Date('2026-09-16T00:00:00+09:00')), '2026-09-21');
  });
  await t.test('Ingram detail keeps published application facts and ignores recommendation counts', () => {
    const html = readFileSync(join(process.cwd(), 'tests/regression/fixtures/ingram-detail.html'), 'utf8');
    assert.equal(parseIngramDeadline('상시 모집'), '');
    assert.equal(parseIngramDeadline('신청 2026.11.18 ~ 2026.11.22'), '2026-11-22');
    assert.equal(detectIngramPlatform('제목', '네이버 블로그 · 인스타그램'), 'blog+instagram');
    assert.deepEqual(parseIngramDetail(html), {
      endDate: '2026-11-22',
      description: '생선구이 2인 식사권 제공',
      mission: '사진 5장과 후기를 등록해 주세요.\n해시태그를 포함해 주세요.',
      channels: '네이버 블로그 · 인스타그램',
      applyCount: 3,
      limitCount: 7,
    });
  });
  await t.test('BlogLab detail keeps source benefit, mission, counts, and published deadline', () => {
    const html = readFileSync(join(process.cwd(), 'tests/regression/fixtures/bloglab-detail.html'), 'utf8');
    assert.equal(parseBlogLabDeadline('상시모집', new Date('2026-11-30T00:00:00+09:00')), '');
    assert.equal(parseBlogLabDeadline('11.25(수) ~ 12.10(목)', new Date('2026-11-30T00:00:00+09:00')), '2026-12-10');
    assert.equal(detectBlogLabPlatform('스레드'), 'etc');
    assert.deepEqual(parseBlogLabDetail(html, new Date('2026-11-30T00:00:00+09:00')), {
      endDate: '2026-12-10',
      description: '제공 제품 : 스탠드 이동식행거',
      mission: '제품 수령 후 후기를 작성해 주세요.\n색상은 랜덤 발송됩니다.',
      applyCount: 43,
      limitCount: 5,
    });
  });
  await t.test('BlogLab boilerplate liability wording is excluded from category evidence', () => {
    const resolved = resolveCampaignCategory({
      title: '[제품/배송형] 인절미 1박스',
      description: '제공내용 : 인절미 1박스',
      dataSource: 'detail',
    });
    assert.notEqual(resolved.category, 'health-medical');
  });
  await t.test('BlogLab keyword matching normalizes location brackets without broadening token matches', () => {
    const campaign = fixture('bloglab-keyword', { title: '[부천] 카페 이용권', description: '아메리카노 제공', location: '경기 부천시' });
    assert.equal(matchesBlogLabKeyword(campaign, '부천 카페'), true);
    assert.equal(matchesBlogLabKeyword(campaign, '부천 맛집'), false);
  });
  await t.test('HUKI detail reads public script-backed benefit and mission with fixed-panel facts', () => {
    const html = readFileSync(join(process.cwd(), 'tests/regression/fixtures/huki-detail.html'), 'utf8');
    assert.equal(parseHukiDeadline('마감 임박', new Date('2026-11-30T00:00:00+09:00')), '');
    assert.equal(parseHukiDeadline('11.17 ~ 11.30', new Date('2026-11-30T00:00:00+09:00')), '2026-11-30');
    assert.deepEqual(parseHukiDetail(html, new Date('2026-11-30T00:00:00+09:00')), {
      endDate: '2026-11-30',
      description: '제공내역 : 원고료 100,000원 제공',
      mission: '사진 30장과 블로그 포스팅을 등록해 주세요.',
      applyCount: 7,
      limitCount: 10,
      imageUrl: 'https://images.example.com/huki.jpg',
    });
  });
  await t.test('HUKI normalises its published multi-area visit labels without guessing delivery', () => {
    assert.equal(inferHukiLocation('[홍대/마포] 오시 망원본점', '', 'blog', 'visit'), '서울 마포구');
    assert.equal(inferHukiLocation('[안양/안산/광명] 스터디카페', '', 'blog', 'visit'), '경기 안양시 안산시 광명시');
    assert.equal(inferHukiLocation('[부산] 체험단', '', 'blog', 'visit'), '부산');
    assert.equal(inferHukiLocation('[반려동물] 사료', '', 'blog', 'delivery'), '재택');
    assert.equal(inferHukiLocation('[원고형] 기자단', '', 'blog', 'press'), undefined);
    assert.equal(extractHukiDetailLocation('제공내역\n주소 : 전북 정읍시 감곡면 중평길 82\n숙소 제공'), '전북 정읍시');
  });
  await t.test('Pavlovu detail keeps public calendar deadline, benefit, counts, and platform badges', () => {
    const html = readFileSync(join(process.cwd(), 'tests/regression/fixtures/pavlovu-detail.html'), 'utf8');
    assert.equal(parsePavlovuDeadline('<meta property="og:description" content="신청기간 11.27(금) ~ 12.02(수)">', new Date('2026-12-01T00:00:00+09:00')), '2026-12-02');
    assert.equal(parsePavlovuDeadline('<div class="pvd_facts"><div><small>신청 마감</small><b>12.02(수)</b></div></div>'), '');
    assert.equal(detectPavlovuPlatform('쇼핑몰'), 'etc');
    assert.equal(detectPavlovuPlatform('쇼츠 쇼핑몰'), 'youtube');
    assert.equal(inferPavlovuLocation('이용권', '강서/양천 · 맛집', 'blog'), '서울 강서구 양천구');
    assert.equal(inferPavlovuLocation('상품', '배송 · 생활', 'blog'), '재택');
    assert.equal(resolvePavlovuCategory('이용권', '', '강서/양천 · 맛집', 'list').category, 'food');
    assert.equal(resolvePavlovuCategory('염색', '', '배송 · 뷰티', 'list').category, 'beauty-salon');
    assert.equal(parsePavlovuDetail('<div class="pvi_r"><dt>카메라 손목</dt><dd>스트랩 블랙 중 택 1</dd></div><div class="pvi_r"><dt>배송 안내</dt><dd>3일 소요</dd></div>').description, '스트랩 블랙 중 택 1');
    assert.deepEqual(parsePavlovuDetail(html), {
      endDate: '2026-12-02',
      description: '기미패치 12개입 (1박스)',
      mission: '블로그 후기 작성',
      applyCount: 3,
      limitCount: 10,
      imageUrl: 'https://pavlovu.com/data/campaign/example.jpg',
    });
  });
  await t.test('ReviewUs detail keeps its public application period, benefit, mission, and counts', () => {
    const html = readFileSync(join(process.cwd(), 'tests/regression/fixtures/reviewus-detail.html'), 'utf8');
    assert.equal(parseReviewUsDeadline('실시간 모집', new Date('2026-11-30T00:00:00+09:00')), '');
    assert.equal(parseReviewUsDeadline('11.27(금) ~ 12.13(일)', new Date('2026-11-30T00:00:00+09:00')), '2026-12-13');
    assert.deepEqual(parseReviewUsDetail(html, new Date('2026-11-30T00:00:00+09:00')), {
      endDate: '2026-12-13',
      description: '무드리프 퍼퓸 핸드크림 밤쉘 1개',
      mission: '사진 3장 이상 첨부 후 인스타그램 후기 작성',
      applyCount: 12,
      limitCount: 3,
    });
  });
  await t.test('Cheheomin API fields retain Korea deadline dates and explicit channel mappings', () => {
    assert.equal(cheheominDate(''), '');
    assert.equal(cheheominDate('2026-12-13T15:00:00.000Z'), '2026-12-14');
    assert.equal(detectCheheominPlatform('NB'), 'blog');
    assert.equal(detectCheheominPlatform('NC'), 'clip');
    assert.equal(detectCheheominPlatform('IR'), 'instagram');
    assert.equal(detectCheheominPlatform('YV'), 'youtube');
    assert.equal(detectCheheominPlatform('UNKNOWN'), 'etc');
  });
  await t.test('Ringble limits inline deadline enrichment while retaining known deadlines', () => {
    const unresolved = Array.from({ length: 75 }, (_, index) => fixture(`ringble-${index}`, { endDate: '' }));
    const known = fixture('ringble-known', { endDate: '2099-12-31' });
    const selected = selectRingbleDeadlineEnrichment([...unresolved, known]);
    assert.equal(selected.length, 60);
    assert.equal(selected.some(campaign => campaign.id === known.id), false);
  });
  await t.test('upstream failures produce unavailable keyword metrics, not invented counts', async () => {
    const original = axios.get;
    axios.get = async () => { throw new Error('Simulated upstream failure'); };
    try {
      const { GET } = await import('../../src/lib/keyword-engine');
      const response = await GET(new Request('http://localhost:3000/api/keyword?query=없는키워드'));
      const payload = await response.json();
      assert.equal(payload.data.totalSearchVolume, null);
      assert.equal(payload.data.totalPosts, null);
      assert.equal(payload.data.monthlyPosts, null);
      assert.equal(payload.data.competitionRatio, null);
      assert.equal(payload.data.grade, 'UNKNOWN');
      assert.deepEqual(payload.data.relatedKeywords, []);
    } finally { axios.get = original; }
  });
  await t.test('OAuth requires signed matching state and verifies provider identity', async () => {
    process.env.GOOGLE_OAUTH_CLIENT_ID = 'configured-id';
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'configured-secret';
    const { GET } = await import('../../src/app/api/auth/callback/[provider]/route');
    const context = { params: Promise.resolve({ provider: 'google' }) };
    assert.equal((await GET(new NextRequest('http://localhost:3000/api/auth/callback/google?code=x&state=forged'), context)).status, 400);
    const original = globalThis.fetch;
    globalThis.fetch = async (url) => new Response(JSON.stringify(String(url).includes('/token') ? { access_token: 'verified-access-token' } : { sub: 'verified-subject', email: 'verified@example.com', email_verified: true, name: 'Verified' }), { status: 200 });
    try {
      const state = auth.signValue({ state: 'valid', provider: 'google', exp: Date.now() + 10000 });
      const response = await GET(new NextRequest('http://localhost:3000/api/auth/callback/google?code=x&state=valid', { headers: { cookie: `oauth_state=${state}` } }), context);
      assert.equal(response.status, 307);
      const sessionToken = response.cookies.get('viral_session')!.value;
      assert.equal(auth.verifyValue(sessionToken)?.sub, 'google:verified-subject');
    } finally { globalThis.fetch = original; }
  });
  await (await db.getDB()).close();
});
