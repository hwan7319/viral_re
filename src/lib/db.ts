import { koreanDate } from './campaign-values';
import { resolveCampaignCategory } from './category_classifier';
import { classifyCampaignShadow } from './category-engine';
import type { Coordinates } from './geocoding';
export const CATEGORY_GROUP_MAP: Record<string, string[]> = {
  'food': ['food', 'food-korean', 'food-western', 'food-japanese', 'food-chinese', 'food-restaurant', 'food-cafe', 'food-pub', 'food-snack', 'food-meat', 'food-omakase', 'food-foreign', '맛집'],
  'food-korean': ['food-korean'],
  'food-western': ['food-western'],
  'food-japanese': ['food-japanese'],
  'food-chinese': ['food-chinese'],
  'food-restaurant': ['food-restaurant', 'food-korean', 'food-western', 'food-japanese', 'food-chinese', 'food'],
  'food-foreign': ['food-foreign', 'food-western', 'food-japanese', 'food-chinese', 'food'],
  'food-cafe': ['food-cafe', '디저트'],
  'food-pub': ['food-pub', '주점', '술집'],
  // A detail filter must stay narrow. Parents include their details above;
  // details must never expand back to every Korean/Japanese restaurant.
  'food-snack': ['food-snack'],
  'food-meat': ['food-meat'],
  'food-omakase': ['food-omakase'],

  'beauty': ['beauty', 'beauty-cosmetic', 'beauty-cosmetics', 'beauty-hair', 'beauty-salon', 'beauty-skin', 'beauty-spa', 'beauty-body', 'health-fitness', 'health-food', 'health-medical'],
  'beauty-cosmetics': ['beauty-cosmetics', 'beauty-cosmetic'],
  'beauty-cosmetic': ['beauty-cosmetics', 'beauty-cosmetic'],
  'beauty-salon': ['beauty-salon', 'beauty-hair'],
  'beauty-hair': ['beauty-hair', 'beauty-salon'],
  'beauty-skin': ['beauty-skin', 'beauty-spa'],
  'beauty-spa': ['beauty-spa', 'beauty-skin'],
  'beauty-body': ['beauty-body'],
  'health-fitness': ['health-fitness', 'health'],
  'health-food': ['health-food'],
  'health-medical': ['health-medical'],

  'travel': ['travel', 'travel-leisure'],
  'accommodation': ['accommodation', 'travel-stay'],
  'travel-stay': ['travel-stay', 'accommodation'],
  'travel-leisure': ['travel-leisure', 'travel'],
  'culture': ['culture'],

  'fashion': ['fashion', 'fashion-clothing', 'fashion-accessory'],
  'fashion-clothing': ['fashion-clothing'],
  'fashion-accessory': ['fashion-accessory'],

  'life': ['life', 'life-goods', 'life-appliances', 'life-auto', 'health-fresh', 'baby', 'pet', 'book', 'hobby'],
  'life-goods': ['life-goods'],
  'life-appliances': ['life-appliances'],
  'life-auto': ['life-auto'],
  'health-fresh': ['health-fresh'],
  'baby': ['baby'],
  'pet': ['pet'],
  'book': ['book'],
  'hobby': ['hobby'],
  'service-fortune': ['service-fortune'],
  // `general` was emitted by early list scrapers. Keep it here while old
  // rows are normalised so the visible "기타" filter can never hide them.
  'etc': ['etc', 'general']
};

import { open, Database } from 'sqlite';
import path from 'path';
import fs from 'fs';

// 🔑 Vercel/서버리스 환경 대응용 글로벌 인메모리 캐시 DB 드라이버 바인딩
const globalRef = global as any;
if (!globalRef.memoryCampaigns) {
  globalRef.memoryCampaigns = [];
}
if (!globalRef.memoryLogs) {
  globalRef.memoryLogs = [];
}


const DELIVERY_SQL = `(COALESCE(title, '') LIKE '%배송%' OR COALESCE(title, '') LIKE '%택배%' OR COALESCE(title, '') LIKE '%재택%' OR COALESCE(title, '') LIKE '%온라인%' OR COALESCE(title, '') LIKE '%전국%' OR COALESCE(description, '') LIKE '%배송%' OR COALESCE(description, '') LIKE '%택배%' OR COALESCE(description, '') LIKE '%재택%' OR COALESCE(description, '') LIKE '%온라인%' OR COALESCE(description, '') LIKE '%전국%' OR COALESCE(location, '') LIKE '%배송%' OR COALESCE(location, '') LIKE '%택배%' OR COALESCE(location, '') LIKE '%재택%' OR COALESCE(location, '') LIKE '%온라인%' OR COALESCE(location, '') LIKE '%전국%' OR COALESCE(mission, '') LIKE '%배송%' OR COALESCE(mission, '') LIKE '%택배%' OR COALESCE(mission, '') LIKE '%재택%' OR COALESCE(mission, '') LIKE '%온라인%' OR COALESCE(mission, '') LIKE '%전국%')`;
const isDeliveryCampaign = (campaign: Campaign) => /배송|택배|재택|온라인|전국/.test(`${campaign.title} ${campaign.description} ${campaign.location || ''} ${campaign.mission || ''}`);
type FilterValue = string | string[] | undefined;

/** Comma-separated URL values and repeated query parameters both mean OR. */
export function filterValues(value: FilterValue): string[] {
  const values = Array.isArray(value) ? value : [value || ''];
  return [...new Set(values.flatMap(item => item.split(',')).map(item => item.trim()).filter(item => item && item !== 'all'))];
}

function platformMatches(platform: string, selected: string[]) {
  return selected.some(value => {
    if (value === 'blog') return ['blog', 'blog+clip', 'blog+instagram', 'naver+instagram'].includes(platform);
    if (value === 'clip') return ['clip', 'blog+clip'].includes(platform);
    if (value === 'instagram') return ['instagram', 'blog+instagram', 'naver+instagram'].includes(platform);
    if (value === 'blog+instagram' || value === 'naver+instagram') return ['blog+instagram', 'naver+instagram'].includes(platform);
    return platform === value;
  });
}

function locationMatches(location: string | undefined, selected: string[]) {
  const normalized = (location || '').toLowerCase();
  const locationTokens = normalized.replace(/[\/,]/g, ' ').split(/\s+/).filter(Boolean);
  return selected.some(value => {
    const parts = value.toLowerCase().split(/\s+/);
    const sido = parts[0].replace(/(특별자치시|특별자치도|광역시|직할시|특별시|자치도|도|시)$/, '');
    if (!normalized.includes(sido)) return false;
    if (parts.length < 2) return true;
    const sigungu = parts[1];
    const stem = sigungu.replace(/(구|군|시)$/, '');
    return locationTokens.includes(sigungu) || (stem.length >= 2 && locationTokens.includes(stem));
  });
}

function isVisitCampaign(campaign: Campaign) {
  return (!!campaign.location?.trim() || /방문\s*안내|방문\s*가능|매장\s*위치|방문\s*주소/.test(campaign.mission || '')) && !isDeliveryCampaign(campaign);
}

/**
 * Some sources publish one program as many app IDs (different slots/options).
 * Keep raw rows for traceability, but show one representative in search when
 * source, normalized title, and location are identical.
 */
function dedupeSearchResults(campaigns: Campaign[]): Campaign[] {
  const selected = new Map<string, Campaign>();
  const normalized = (value?: string) => (value || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const isBetterRepresentative = (candidate: Campaign, current: Campaign) => {
    const candidateVerified = candidate.dataSource === 'detail' || candidate.dataSource === 'api';
    const currentVerified = current.dataSource === 'detail' || current.dataSource === 'api';
    if (candidateVerified !== currentVerified) return candidateVerified;
    const candidateDescriptionLength = (candidate.description || '').replace(/\s+/g, '').length;
    const currentDescriptionLength = (current.description || '').replace(/\s+/g, '').length;
    if (candidateDescriptionLength !== currentDescriptionLength) return candidateDescriptionLength > currentDescriptionLength;
    const candidateUpdatedAt = Date.parse(candidate.updatedAt || '') || 0;
    const currentUpdatedAt = Date.parse(current.updatedAt || '') || 0;
    return candidateUpdatedAt !== currentUpdatedAt ? candidateUpdatedAt > currentUpdatedAt : candidate.id > current.id;
  };
  for (const campaign of campaigns) {
    // The duplicate app-id pattern has been verified for OhMyBlog. Restricting
    // collapse to this source prevents hiding legitimately separate campaigns
    // from other providers until each provider has an equivalent contract.
    const canCollapse = normalized(campaign.targetSite) === '오마이블로그';
    const key = canCollapse
      ? [normalized(campaign.targetSite), normalized(campaign.title), normalized(campaign.location)].join('|')
      : campaign.id;
    const existing = selected.get(key);
    if (!existing || isBetterRepresentative(campaign, existing)) selected.set(key, campaign);
  }
  return [...selected.values()];
}

export interface Campaign {
  id: string;          // 고유 ID (예: revu_12345)
  title: string;       // 캠페인 제목
  description: string; // 제공 내역 (예: 5만원 식사권)
  platform: 'blog' | 'clip' | 'blog+clip' | 'blog+instagram' | 'instagram' | 'youtube' | 'coupang' | 'etc' | string; // 플랫폼 구분
  category: string; // 카테고리 (세분화 맵핑 대응을 위해 string으로 완화)
  location?: string;   // 지역 (예: 서울 강남구, 경기 수원시 등)
  latitude?: number;   // 공개 상세 주소에서 검증한 WGS84 위도
  longitude?: number;  // 공개 상세 주소에서 검증한 WGS84 경도
  geocodedAddress?: string;
  geocodedAt?: string;
  geocodeStatus?: 'verified' | 'no-address' | 'not-found' | 'failed';
  campaignUrl: string; // 원본 상세 페이지 URL
  imageUrl: string;    // 이미지 URL
  targetSite: string;  // 출처 사이트 (예: 레뷰, 디너의여왕)
  limitCount: number;  // 모집 인원
  applyCount: number;  // 지원 인원
  startDate?: string;  // 모집 시작일 (YYYY-MM-DD)
  endDate: string;     // 모집 종료일 (YYYY-MM-DD)
  createdAt: string;   // 수집일 (ISO 8601)
  updatedAt: string;   // 최근 갱신일 (ISO 8601)
  dataSource?: 'list' | 'detail' | 'api'; // 값 검증 근거
  /** Source taxonomy is retained separately from Viral-Re's canonical category. */
  sourceCategory?: string;
  categoryEvidence?: 'source-category' | 'detail-text' | 'list-text' | 'title' | 'unclassified' | 'legacy';
  categoryConfidence?: 'high' | 'medium' | 'low' | 'none';
  categoryRuleVersion?: string;
  categoryParent?: string;
  categoryTags?: string;
  categoryScore?: number;
  categoryReasons?: string;
  categoryEngineVersion?: string;
  searchKeywords?: string; // 수집 당시의 검색 키워드 매핑 태그 (예: ",치킨,삼겹살,")
  mission?: string;    // 실제 업체측 리뷰어 미션 안내 / 가이드라인 (예: "지정 키워드 3개 포함, 사진 10장 및 동영상 1개, 지도 첨부 필수")
}

// 🔑 실제 회원 정보 데이터 인터페이스
export interface User {
  id: string;        // 고유 ID (소셜 제공 ID 또는 이메일 해시)
  name: string;      // 사용자 닉네임 / 이름
  email: string;     // 이메일
  avatar: string;    // 아바타 이미지 URL
  provider: string;  // 인증 제공처 (Google, Naver, Kakao, Instagram 등)
  createdAt: string; // 가입일 (ISO 8601)
  updatedAt: string; // 정보 수정일 (ISO 8601)
}

const DB_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');
const DB_FILE = path.join(DB_DIR, 'review-moa.db');

let dbInstance: Database | null = null;
let writeQueue: Promise<unknown> = Promise.resolve();

function serializeWrite<T>(operation: () => Promise<T>): Promise<T> {
  const task = writeQueue.then(operation);
  writeQueue = task.catch(() => undefined);
  return task;
}

// SQLite DB 초기화 및 연결
async function initializeDB(): Promise<Database> {
  if (dbInstance) return dbInstance;

  // 🔑 Vercel 빌드 및 서버리스 read-only 샌드박스 등인지 체크
  const isServerless = process.env.VERCEL || process.env.NOW_BUILDER;
  const targetDbFile = isServerless ? ':memory:' : DB_FILE;

  if (!isServerless && !fs.existsSync(/* turbopackIgnore: true */ DB_DIR)) {
    fs.mkdirSync(DB_DIR, { recursive: true });
  }

  try {
    // 🔑 Vercel 빌드 타임 C++ Native 바이너리 링크 오류 회피를 위한 동적 require
    const sqlite3Module = require('sqlite3');
    const sqlite3Driver = sqlite3Module.verbose ? sqlite3Module.verbose() : sqlite3Module;

    dbInstance = await open({
      filename: targetDbFile,
      driver: sqlite3Driver.Database,
    });
  } catch (err: any) {
    dbInstance = null;
    throw new Error('SQLite database unavailable', { cause: err });
  }

  if (!dbInstance) {
    throw new Error('Database initialization failed.');
  }

  await dbInstance.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 10000; PRAGMA foreign_keys = ON;');

  // 스키마 초기 설정
  await dbInstance.exec(`
    CREATE TABLE IF NOT EXISTS campaigns (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      platform TEXT NOT NULL,
      category TEXT NOT NULL,
      location TEXT,
      latitude REAL,
      longitude REAL,
      geocodedAddress TEXT,
      geocodedAt TEXT,
      geocodeStatus TEXT,
      campaignUrl TEXT NOT NULL,
      imageUrl TEXT NOT NULL,
      targetSite TEXT NOT NULL,
      limitCount INTEGER DEFAULT 0,
      applyCount INTEGER DEFAULT 0,
      startDate TEXT,
      endDate TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      searchKeywords TEXT,
      dataSource TEXT DEFAULT 'list',
      sourceCategory TEXT,
      categoryEvidence TEXT,
      categoryConfidence TEXT,
      categoryRuleVersion TEXT
    );

    CREATE TABLE IF NOT EXISTS crawling_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      targetSite TEXT NOT NULL,
      status TEXT NOT NULL,
      collectedCount INTEGER DEFAULT 0,
      errorMessage TEXT,
      executedAt TEXT DEFAULT (datetime('now', 'localtime'))
    );

    -- A keyword run needs source-level evidence: a large returned list is not
    -- proof that any record actually matched the user's query.
    CREATE TABLE IF NOT EXISTS keyword_crawl_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      keyword TEXT NOT NULL,
      targetSite TEXT NOT NULL,
      status TEXT NOT NULL,
      collectedCount INTEGER DEFAULT 0,
      matchedCount INTEGER DEFAULT 0,
      durationMs INTEGER DEFAULT 0,
      errorMessage TEXT,
      executedAt TEXT NOT NULL
    );

    -- 🔑 실제 회원 관리를 위한 users 테이블 추가
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      avatar TEXT,
      provider TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );

    -- 🔑 사용자별 관심(찜하기) 캠페인을 연동할 user_bookmarks 테이블 추가
    CREATE TABLE IF NOT EXISTS user_bookmarks (
      userId TEXT NOT NULL,
      campaignId TEXT NOT NULL,
      createdAt TEXT DEFAULT (datetime('now', 'localtime')),
      PRIMARY KEY (userId, campaignId),
      FOREIGN KEY (userId) REFERENCES users (id) ON DELETE CASCADE,
      FOREIGN KEY (campaignId) REFERENCES campaigns (id) ON DELETE CASCADE
    );

    -- 🔑 실시간 인기 검색어 랭킹 산출을 위한 search_logs 테이블 추가
    CREATE TABLE IF NOT EXISTS search_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      keyword TEXT NOT NULL,
      searchedAt TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS trending_rank_snapshots (
      keyword TEXT PRIMARY KEY,
      rank INTEGER NOT NULL,
      seenAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS keyword_blog_snapshots (
      keyword TEXT NOT NULL,
      observedOn TEXT NOT NULL,
      totalPosts INTEGER NOT NULL,
      samplePosts INTEGER NOT NULL,
      sampleDays INTEGER NOT NULL,
      PRIMARY KEY (keyword, observedOn)
    );

    -- 속도 향상을 위한 인덱스 생성
    CREATE INDEX IF NOT EXISTS idx_campaigns_search ON campaigns (title, description);
    CREATE INDEX IF NOT EXISTS idx_campaigns_filters ON campaigns (platform, category, targetSite);
    CREATE INDEX IF NOT EXISTS idx_campaigns_end_date ON campaigns (endDate);
    CREATE INDEX IF NOT EXISTS idx_user_bookmarks_user ON user_bookmarks (userId);
    CREATE INDEX IF NOT EXISTS idx_search_logs_keyword ON search_logs (keyword);
    CREATE INDEX IF NOT EXISTS idx_keyword_blog_snapshots_keyword ON keyword_blog_snapshots (keyword, observedOn);
    CREATE INDEX IF NOT EXISTS idx_keyword_crawl_logs_keyword ON keyword_crawl_logs (keyword, executedAt DESC);
  `);

  // [하이브리드 대응] 기존 테이블에 searchKeywords 컬럼이 없는 구버전 DB 대비 컬럼 안전 추가
  try {
    await dbInstance.exec('ALTER TABLE campaigns ADD COLUMN searchKeywords TEXT');
  } catch (e) {}

  try {
    await dbInstance.exec('ALTER TABLE campaigns ADD COLUMN mission TEXT');
  } catch (e) {}

  try {
    await dbInstance.exec("ALTER TABLE campaigns ADD COLUMN dataSource TEXT DEFAULT 'list'");
  } catch (e) {}
  for (const statement of [
    'ALTER TABLE campaigns ADD COLUMN sourceCategory TEXT',
    'ALTER TABLE campaigns ADD COLUMN categoryEvidence TEXT',
    'ALTER TABLE campaigns ADD COLUMN categoryConfidence TEXT',
    'ALTER TABLE campaigns ADD COLUMN categoryRuleVersion TEXT',
    'ALTER TABLE campaigns ADD COLUMN categoryParent TEXT',
    'ALTER TABLE campaigns ADD COLUMN categoryTags TEXT',
    'ALTER TABLE campaigns ADD COLUMN categoryScore REAL',
    'ALTER TABLE campaigns ADD COLUMN categoryReasons TEXT',
    'ALTER TABLE campaigns ADD COLUMN categoryEngineVersion TEXT',
    'ALTER TABLE campaigns ADD COLUMN latitude REAL',
    'ALTER TABLE campaigns ADD COLUMN longitude REAL',
    'ALTER TABLE campaigns ADD COLUMN geocodedAddress TEXT',
    'ALTER TABLE campaigns ADD COLUMN geocodedAt TEXT',
    'ALTER TABLE campaigns ADD COLUMN geocodeStatus TEXT',
  ]) {
    try { await dbInstance.exec(statement); } catch (e) {}
  }

  await dbInstance.exec('CREATE INDEX IF NOT EXISTS idx_campaigns_coordinates ON campaigns (latitude, longitude)');

  // Empty databases may be seeded; original deadlines must never be extended.
  try {
    // 🔑 [EC2/서버리스 공통] DB 시딩 및 JSON 스냅샷 자동 동기화
    const jsonPath = path.join(DB_DIR, 'campaigns.json');
    if (fs.existsSync(jsonPath)) {
      const rowCount = await dbInstance.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM campaigns');
      const currentCnt = rowCount?.cnt || 0;
      if (currentCnt === 0) {
        const fileData = fs.readFileSync(jsonPath, 'utf-8');
        const loaded: Campaign[] = JSON.parse(fileData);
        if (loaded.length > 0) {
          console.log(`[DB-AutoSeed] Seeding ${loaded.length} snapshot campaigns into SQLite DB...`);
          await writeCampaigns(loaded);
        }
      }
    }
  } catch (err) { throw new Error("Campaign snapshot initialization failed", { cause: err }); }

  return dbInstance;
}

// 캠페인 데이터 조건 검색 조회 (검색 키워드 태그 조건 및 방문/배송 필터 추가)
export async function queryCampaigns(filters: {
  search?: string;
  platform?: FilterValue;
  category?: FilterValue;
  location?: FilterValue;
  targetSite?: FilterValue;
  sortBy?: string;
  type?: FilterValue; // 'visit' | 'delivery', multiple values are ORed
}): Promise<Campaign[]> {
  const isServerless = !!(process.env.VERCEL || process.env.NOW_BUILDER || globalRef.isMockDb);

  // 🔑 Vercel/서버리스 환경인 경우: DB를 통하지 않고 인메모리 버퍼에서 직접 JS 쿼리 필터링 및 정렬 반환
  if (isServerless) {
    // 💡 [서버리스 메모리 하이브리드 복구] 메모리가 초기화되어 빈 상태인 경우, 배포된 campaigns.json 스냅샷 파일에서 메모리를 즉시 Rehydrate 복구합니다.
    if (globalRef.memoryCampaigns.length === 0) {
      try {
        const jsonPath = path.join(DB_DIR, 'campaigns.json');
        if (fs.existsSync(jsonPath)) {
          const fileData = fs.readFileSync(jsonPath, 'utf-8');
          const loaded: Campaign[] = JSON.parse(fileData);
          globalRef.memoryCampaigns = loaded;

        }
      } catch (err: any) {
        console.error('[Vercel-Rehydration] Failed to rehydrate memoryCampaigns:', err.message);
      }
    }

    const today = new Date();
    const todayStr = koreanDate(today);

    const activeMemory = globalRef.memoryCampaigns as Campaign[];

    // 당일 기준 마감된 건 검색 목록에서 제외 필터링 기본 탑재
    const recentlyObserved = Date.now() - 48 * 60 * 60 * 1000;
    let result: Campaign[] = activeMemory.filter((c: Campaign) =>
      c.endDate >= todayStr || (!c.endDate && Date.parse(c.updatedAt) >= recentlyObserved)
    );
    
    // 1. 검색어 정밀 필터 (제목, 본문 혜택, 위치, 미션, 출처 사이트명에서 직접 연관 매칭)
    if (filters.search) {
      const s = filters.search.trim().toLowerCase();
      if (s) {
        result = result.filter(c => {
          const titleLower = c.title.toLowerCase();
          const descLower = c.description.toLowerCase();
          const locLower = (c.location || '').toLowerCase();
          const missionLower = (c.mission || '').toLowerCase();
          const siteLower = (c.targetSite || '').toLowerCase();
          const keywordTags = (c.searchKeywords || '').split(',').map(value => value.trim().toLowerCase());

          const titleMatch = titleLower.includes(s);
          const descMatch = descLower.includes(s) && 
                            !descLower.includes(`${s} 제공불가`) && 
                            !descLower.includes(`${s} 제공 불가`) && 
                            !descLower.includes(`${s} 제외`) && 
                            !descLower.includes(`${s} 불가`);
          const locMatch = locLower.includes(s);
          const missionMatch = missionLower.includes(s);
          const siteMatch = siteLower.includes(s);
          const keywordTagMatch = keywordTags.includes(s);

          return titleMatch || descMatch || locMatch || missionMatch || siteMatch || keywordTagMatch;
        });
      }
    }
    // Each selected value within a filter is ORed; filter groups remain ANDed.
    const platforms = filterValues(filters.platform);
    if (platforms.length) result = result.filter(c => platformMatches(c.platform, platforms));

    const categories = filterValues(filters.category);
    if (categories.length) {
      const matches = new Set(categories.flatMap(category => CATEGORY_GROUP_MAP[category] || [category]));
      result = result.filter(c => matches.has(c.category));
    }

    const locations = filterValues(filters.location);
    if (locations.length) result = result.filter(c => locationMatches(c.location, locations));

    const targetSites = filterValues(filters.targetSite);
    if (targetSites.length) result = result.filter(c => targetSites.some(site => c.targetSite && (c.targetSite.includes(site) || site.includes(c.targetSite))));

    const types = filterValues(filters.type);
    if (types.length) result = result.filter(c => types.some(type => type === 'visit' ? isVisitCampaign(c) : type === 'delivery' && isDeliveryCampaign(c)));

    result = dedupeSearchResults(result);
    // 6. 정렬
    const nowStr = koreanDate();
    if (filters.sortBy === 'endDate') {
      result.sort((a, b) => {
        const aActive = a.endDate >= nowStr ? 0 : 1;
        const bActive = b.endDate >= nowStr ? 0 : 1;
        if (aActive !== bActive) return aActive - bActive;
        const endCmp = a.endDate.localeCompare(b.endDate);
        if (endCmp !== 0) return endCmp;
        return (b.updatedAt || '').localeCompare(a.updatedAt || '') || (b.id || '').localeCompare(a.id || '');
      });
    } else if (filters.sortBy === 'popular') {
      result.sort((a, b) => {
        const rateA = a.limitCount === 0 ? 0 : a.applyCount / a.limitCount;
        const rateB = b.limitCount === 0 ? 0 : b.applyCount / b.limitCount;
        if (rateB !== rateA) return rateB - rateA;
        return (b.id || '').localeCompare(a.id || '');
      });
    } else {
      result.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '') || (b.id || '').localeCompare(a.id || ''));
    }
    
    // Pagination belongs to the HTTP boundary; internal queries retain all matches.
    return result;
  }

  const db = await getDB();
  const todayStr = koreanDate();
  // 당일 기준 마감된 건 검색 목록에서 제외 조건 기본 탑재 (endDate >= 오늘)
  let query = "SELECT * FROM campaigns WHERE (endDate >= ? OR (endDate = '' AND datetime(updatedAt) >= datetime('now', '-2 days')))";
  const params: any[] = [todayStr];

  // 1. 검색어 정밀 필터 (제목, 본문 혜택, 위치, 미션, 출처 사이트명에서 직접 연관 매칭 + 부정어 제외)
  if (filters.search) {
    const s = filters.search.trim().replace(/[\\%_]/g, '\\$&');
    if (s) {
      query += ' AND (title LIKE ? OR (description LIKE ? AND description NOT LIKE ? AND description NOT LIKE ? AND description NOT LIKE ? AND description NOT LIKE ?) OR location LIKE ? OR mission LIKE ? OR targetSite LIKE ? OR searchKeywords LIKE ?)';
      const searchParam = `%${s}%`;
      const noParam1 = `%${s} 제공불가%`;
      const noParam2 = `%${s} 제공 불가%`;
      params.push(searchParam, searchParam, noParam1, noParam2, `%${s} 제외%`, `%${s} 불가%`, searchParam, searchParam, searchParam, `%,${s},%`);
    }
  }

  // Each selected value within a filter is ORed; different filter groups remain ANDed.
  const platforms = filterValues(filters.platform);
  if (platforms.length) {
    const values = [...new Set(platforms.flatMap(value => {
      if (value === 'blog') return ['blog', 'blog+clip', 'blog+instagram', 'naver+instagram'];
      if (value === 'clip') return ['clip', 'blog+clip'];
      if (value === 'instagram') return ['instagram', 'blog+instagram', 'naver+instagram'];
      if (value === 'blog+instagram' || value === 'naver+instagram') return ['blog+instagram', 'naver+instagram'];
      return [value];
    }))];
    query += ` AND platform IN (${values.map(() => '?').join(', ')})`;
    params.push(...values);
  }

  const categories = filterValues(filters.category);
  if (categories.length) {
    const values = [...new Set(categories.flatMap(category => CATEGORY_GROUP_MAP[category] || [category]))];
    query += ` AND category IN (${values.map(() => '?').join(', ')})`;
    params.push(...values);
  }

  const locations = filterValues(filters.location);
  if (locations.length) {
    const clauses: string[] = [];
    for (const value of locations) {
      const parts = value.split(/\s+/);
      const sido = parts[0].replace(/(특별자치시|특별자치도|광역시|직할시|특별시|자치도|도|시)$/, '');
      if (parts.length < 2) {
        clauses.push('location LIKE ?');
        params.push(`%${sido}%`);
      } else {
        const sigungu = parts[1];
        const stem = sigungu.replace(/(구|군|시)$/, '');
        // Districts must be matched as address tokens. Substring matching makes
        // 서구 match 달서구 and 중구 match 중랑구. Slashes are normalized because
        // a few source sites use forms such as "대구/서구".
        const normalizedLocation = "REPLACE(REPLACE(location, '/', ' '), ',', ' ')";
        const districtValues = [sigungu, ...(stem.length >= 2 ? [stem] : [])];
        const districtClauses = districtValues.flatMap(() => [`${normalizedLocation} LIKE ?`, `${normalizedLocation} LIKE ?`]);
        clauses.push(`(location LIKE ? AND (${districtClauses.join(' OR ')}))`);
        params.push(`%${sido}%`);
        for (const district of districtValues) params.push(`% ${district}`, `% ${district} %`);
      }
    }
    query += ` AND (${clauses.join(' OR ')})`;
  }

  const targetSites = filterValues(filters.targetSite);
  if (targetSites.length) {
    query += ` AND (${targetSites.map(() => '(targetSite LIKE ? OR ? LIKE "%" || targetSite || "%")').join(' OR ')})`;
    targetSites.forEach(site => params.push(`%${site}%`, site));
  }

  const types = filterValues(filters.type);
  if (types.length) {
    const typeClauses = types.flatMap(type => type === 'visit'
      ? [`((location IS NOT NULL AND TRIM(location) != '') OR COALESCE(mission, '') LIKE '%방문 안내%' OR COALESCE(mission, '') LIKE '%방문 가능%' OR COALESCE(mission, '') LIKE '%매장 위치%' OR COALESCE(mission, '') LIKE '%방문 주소%') AND NOT ${DELIVERY_SQL}`]
      : type === 'delivery' ? [DELIVERY_SQL] : []);
    if (typeClauses.length) query += ` AND (${typeClauses.join(' OR ')})`;
  }

  // 6. 정렬
  const nowStr = koreanDate();
  if (filters.sortBy === 'endDate') {
    query += ` ORDER BY 
      CASE WHEN endDate >= '${nowStr}' THEN 0 ELSE 1 END,
      endDate ASC, 
      updatedAt DESC,
      id DESC`;
  } else if (filters.sortBy === 'popular') {
    query += ' ORDER BY CASE WHEN limitCount = 0 THEN 0 ELSE CAST(applyCount AS REAL) / limitCount END DESC, id DESC';
  } else {
    query += ' ORDER BY createdAt DESC, id DESC';
  }

  query = query.replace(/(?:NOT )?LIKE \?/g, match => `${match} ESCAPE '\\'`);

  // Return the complete filtered set for accurate counts and pagination.

  const rows = await db.all<Campaign[]>(query, params);
  if (rows.length === 0 && !filters.search && (!filters.category || filters.category === 'all')) {
    const totalCount = await db.get('SELECT COUNT(*) as cnt FROM campaigns');
    if (!totalCount || totalCount.cnt === 0) {
      const jsonPath = path.join(DB_DIR, 'campaigns.json');
      if (fs.existsSync(jsonPath)) {
        const fileData = fs.readFileSync(jsonPath, 'utf-8');
        const loaded: Campaign[] = JSON.parse(fileData);
        if (loaded.length > 0) {
          console.log(`[DB-QueryAutoSeed] Seeding ${loaded.length} snapshot campaigns into SQLite DB...`);
          await insertOrUpdateCampaigns(loaded);
          return dedupeSearchResults(await db.all<Campaign[]>(query, params));
        }
      }
    }
  }
  return dedupeSearchResults(rows);
}

function isDummyCampaignItem(c: Campaign): boolean {
  if (!c || !c.title) return true;
  const t = c.title.trim().toLowerCase();
  const d = (c.description || '').trim().toLowerCase();
  const id = (c.id || '').trim().toLowerCase();
  if (t === 'test' || t === 'dummy' || t === 'mock' || t === '참여 조건' || t === '참여조건') return true;
  if (t.includes('[1원 상당] test') || t.includes('test [1원') || (t.includes('test') && (d.includes('1원') || d.includes('test')))) return true;
  if (id.startsWith('test-') || id.startsWith('dummy-') || id.startsWith('mock-')) return true;
  if (t.length < 2) return true;
  return false;
}

// 목록 수집기는 제목만으로도 원래 분류를 알 수 있는 경우가 많다. `etc`와 과거 `general`은
// 최후의 보류값으로만 남기고, 업서트 경계에서 한 번 더 표준 분류를 적용한다.
function normalizeCampaignCategory(campaign: Campaign): Campaign {
  const rawCategories = (campaign.sourceCategory || '').split(/\s*>\s*|\s*\/\s*/).map(value => value.trim()).filter(Boolean);
  const resolved = resolveCampaignCategory({
    title: campaign.title,
    description: campaign.description,
    rawCategories,
    dataSource: campaign.dataSource,
  });
  // A specific source taxonomy is stronger than a previous heuristic. For an
  // already explicit canonical category, preserve it unless a source category
  // proves a more precise replacement.
  const shouldReplace = campaign.category === 'etc' || campaign.category === 'general' || resolved.evidence === 'source-category';
  return {
    ...campaign,
    category: shouldReplace ? resolved.category : campaign.category,
    sourceCategory: campaign.sourceCategory || resolved.sourceCategory || undefined,
    categoryEvidence: campaign.categoryEvidence || (shouldReplace ? resolved.evidence : 'legacy'),
    categoryConfidence: campaign.categoryConfidence || (shouldReplace ? resolved.confidence : 'medium'),
    categoryRuleVersion: campaign.categoryRuleVersion || resolved.ruleVersion,
  };
}

const categoryEvidenceRank: Record<string, number> = {
  unclassified: 0,
  legacy: 1,
  title: 2,
  'list-text': 3,
  'detail-text': 4,
  'source-category': 5,
};

function shouldKeepIncomingCategory(existing: Pick<Campaign, 'categoryEvidence'>, incoming: Pick<Campaign, 'categoryEvidence'>) {
  return (categoryEvidenceRank[incoming.categoryEvidence || 'unclassified'] || 0)
    >= (categoryEvidenceRank[existing.categoryEvidence || 'legacy'] || 0);
}

// 다량의 캠페인 데이터 Upsert (기존 키워드 태그 누적 결합 처리)
async function writeCampaigns(campaigns: Campaign[]): Promise<{ inserted: number; updated: number }> {
  const isServerless = !!(process.env.VERCEL || process.env.NOW_BUILDER || globalRef.isMockDb);

  // 🔑 Vercel/서버리스 환경인 경우: DB 쓰기가 금지되므로 글로벌 메모리 변수에 데이터를 업서트하여 실시간 수집 보장
  if (isServerless) {
    let inserted = 0;
    let updated = 0;
    
    for (const input of campaigns) {
      const c = normalizeCampaignCategory(input);
      const shadow = classifyCampaignShadow({ ...c, legacyCategory: c.category });
      if (isDummyCampaignItem(c)) continue;
      const idx = globalRef.memoryCampaigns.findIndex((x: Campaign) => x.id === c.id);
      if (idx > -1) {
        const existingCampaign = globalRef.memoryCampaigns[idx] as Campaign;
        let finalKeywords = globalRef.memoryCampaigns[idx].searchKeywords || '';
        if (c.searchKeywords) {
          const newKeywords = c.searchKeywords.split(',').filter(Boolean);
          const currentKeywordsSet = new Set(finalKeywords.split(',').filter(Boolean));
          newKeywords.forEach(k => currentKeywordsSet.add(k));
          finalKeywords = currentKeywordsSet.size > 0 ? `,${Array.from(currentKeywordsSet).join(',')},` : '';
        }

        const existingDesc = existingCampaign.description || '';
        const existingTitle = existingCampaign.title || '';
        let finalDesc = c.description;
        if (existingDesc && existingDesc !== existingTitle && (!c.description || c.description === c.title || c.description.startsWith(c.title))) {
          finalDesc = existingDesc;
        }
        const sourceRank: Record<string, number> = { list: 1, api: 2, detail: 3 };
        const existingSource = existingCampaign.dataSource || 'list';
        const incomingSource = c.dataSource || 'list';
        const finalSource = (sourceRank[existingSource] || 1) > (sourceRank[incomingSource] || 1) ? existingSource : incomingSource;
        const finalLimitCount = c.limitCount > 0 ? c.limitCount : existingCampaign.limitCount;
        const finalApplyCount = c.limitCount > 0 || c.applyCount > 0 ? c.applyCount : existingCampaign.applyCount;
        const useIncomingCategory = shouldKeepIncomingCategory(existingCampaign, c);
        
        globalRef.memoryCampaigns[idx] = {
          ...existingCampaign,
          ...c,
          category: useIncomingCategory ? c.category : existingCampaign.category,
          categoryEvidence: useIncomingCategory ? c.categoryEvidence : existingCampaign.categoryEvidence,
          categoryConfidence: useIncomingCategory ? c.categoryConfidence : existingCampaign.categoryConfidence,
          categoryRuleVersion: useIncomingCategory ? c.categoryRuleVersion : existingCampaign.categoryRuleVersion,
          sourceCategory: c.sourceCategory || existingCampaign.sourceCategory,
          description: finalDesc,
          location: c.location || globalRef.memoryCampaigns[idx].location,
          limitCount: finalLimitCount,
          applyCount: finalApplyCount,
          endDate: c.endDate || globalRef.memoryCampaigns[idx].endDate,
          searchKeywords: finalKeywords,
          mission: c.mission || globalRef.memoryCampaigns[idx].mission,
          categoryParent: shadow.parent,
          categoryTags: JSON.stringify(shadow.tags),
          categoryScore: shadow.score,
          categoryReasons: JSON.stringify(shadow.reasons),
          categoryEngineVersion: shadow.version,
          dataSource: finalSource,
          updatedAt: new Date().toISOString()
        };
        updated++;
      } else {
        globalRef.memoryCampaigns.push({
          ...c,
          categoryParent: shadow.parent,
          categoryTags: JSON.stringify(shadow.tags),
          categoryScore: shadow.score,
          categoryReasons: JSON.stringify(shadow.reasons),
          categoryEngineVersion: shadow.version,
          createdAt: c.createdAt || new Date().toISOString(),
          updatedAt: c.updatedAt || new Date().toISOString()
        });
        inserted++;
      }
    }
    return { inserted, updated };
  }

  const db = dbInstance || await getDB();
  
  let inserted = 0;
  let updated = 0;

  await db.run('BEGIN TRANSACTION');

  try {
    for (const input of campaigns) {
      const c = normalizeCampaignCategory(input);
      const shadow = classifyCampaignShadow({ ...c, legacyCategory: c.category });
      if (isDummyCampaignItem(c)) continue;
      const existing = await db.get('SELECT id, title, description, imageUrl, searchKeywords, endDate, dataSource, location, mission, limitCount, applyCount, category, sourceCategory, categoryEvidence, categoryConfidence, categoryRuleVersion FROM campaigns WHERE id = ?', [c.id]);

      if (existing) {
        let finalKeywords = existing.searchKeywords || '';
        if (c.searchKeywords) {
          const newKeywords = c.searchKeywords.split(',').filter(Boolean);
          const currentKeywordsSet = new Set(finalKeywords.split(',').filter(Boolean));
          newKeywords.forEach(k => currentKeywordsSet.add(k));
          finalKeywords = currentKeywordsSet.size > 0 ? `,${Array.from(currentKeywordsSet).join(',')},` : '';
        }

        const existingDesc = existing.description || '';
        const existingTitle = existing.title || '';
        let finalDesc = c.description;
        if (existingDesc && existingDesc !== existingTitle && (!c.description || c.description === c.title || c.description.startsWith(c.title))) {
          finalDesc = existingDesc;
        }
        const sourceRank: Record<string, number> = { list: 1, api: 2, detail: 3 };
        const existingSource = String(existing.dataSource || 'list');
        const incomingSource = c.dataSource || 'list';
        const finalSource = (sourceRank[existingSource] || 1) > (sourceRank[incomingSource] || 1) ? existingSource : incomingSource;
        const incomingImageIsFallback = !c.imageUrl || c.imageUrl.includes('/icon.png');
        const finalImageUrl = incomingImageIsFallback && existing.imageUrl && !existing.imageUrl.includes('/icon.png')
          ? existing.imageUrl
          : c.imageUrl;
        const finalLimitCount = c.limitCount > 0 ? c.limitCount : Number(existing.limitCount || 0);
        const finalApplyCount = c.limitCount > 0 || c.applyCount > 0 ? c.applyCount : Number(existing.applyCount || 0);
        const useIncomingCategory = shouldKeepIncomingCategory(existing as Campaign, c);
        const finalCategory = useIncomingCategory ? c.category : existing.category;
        const finalCategoryEvidence = useIncomingCategory ? c.categoryEvidence : existing.categoryEvidence;
        const finalCategoryConfidence = useIncomingCategory ? c.categoryConfidence : existing.categoryConfidence;
        const finalCategoryRuleVersion = useIncomingCategory ? c.categoryRuleVersion : existing.categoryRuleVersion;

        await db.run(
          `UPDATE campaigns SET 
            title = ?, description = ?, platform = ?, category = ?, 
            location = ?, campaignUrl = ?, imageUrl = ?, targetSite = ?, 
            limitCount = ?, applyCount = ?, startDate = ?, endDate = ?, 
            updatedAt = ?, searchKeywords = ?, dataSource = ?,
            mission = CASE WHEN ? IS NOT NULL AND ? != '' THEN ? ELSE mission END,
            geocodeStatus = CASE WHEN ? = 1 AND (latitude IS NULL OR longitude IS NULL) THEN NULL ELSE geocodeStatus END,
            sourceCategory = COALESCE(?, sourceCategory),
            categoryEvidence = ?, categoryConfidence = ?, categoryRuleVersion = ?,
            categoryParent = ?, categoryTags = ?, categoryScore = ?, categoryReasons = ?, categoryEngineVersion = ?
          WHERE id = ?`,
          [
            c.title, finalDesc, c.platform, finalCategory,
            c.location || existing.location || null, c.campaignUrl, finalImageUrl, c.targetSite,
            finalLimitCount, finalApplyCount, c.startDate || null, c.endDate || existing.endDate,
            new Date().toISOString(), finalKeywords, finalSource,
            c.mission || null, c.mission || null, c.mission || null,
            c.mission && c.mission !== existing.mission ? 1 : 0,
            c.sourceCategory || existing.sourceCategory || null,
            finalCategoryEvidence || 'legacy',
            finalCategoryConfidence || 'medium',
            finalCategoryRuleVersion || null,
            shadow.parent, JSON.stringify(shadow.tags), shadow.score, JSON.stringify(shadow.reasons), shadow.version,
            c.id
          ]
        );
        updated++;
      } else {
        await db.run(
          `INSERT INTO campaigns (
            id, title, description, platform, category, location, 
            campaignUrl, imageUrl, targetSite, limitCount, applyCount, 
            startDate, endDate, createdAt, updatedAt, searchKeywords, mission, dataSource,
            sourceCategory, categoryEvidence, categoryConfidence, categoryRuleVersion,
            categoryParent, categoryTags, categoryScore, categoryReasons, categoryEngineVersion
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            c.id, c.title, c.description, c.platform, c.category,
            c.location || null, c.campaignUrl, c.imageUrl, c.targetSite,
            c.limitCount, c.applyCount, c.startDate || null, c.endDate,
            c.createdAt, c.updatedAt, c.searchKeywords || null, c.mission || null, c.dataSource || 'list',
            c.sourceCategory || null, c.categoryEvidence || 'unclassified', c.categoryConfidence || 'none', c.categoryRuleVersion || null,
            shadow.parent, JSON.stringify(shadow.tags), shadow.score, JSON.stringify(shadow.reasons), shadow.version
          ]
        );
        inserted++;
      }
    }
    await db.run('COMMIT');
  } catch (error) {
    await db.run('ROLLBACK');
    console.error('Failed to upsert campaigns transaction:', error);
    throw error;
  }

  // 🔑 로컬 맥북 환경일 때만: SQLite 데이터를 JSON 스냅샷 파일로도 즉시 동시성 백업 쓰기!
  // 이렇게 하면 Git 커밋/푸시 시 항상 전체 데이터베이스의 최신 스냅샷이 Vercel 서버로 함께 배포됩니다.
  if (!isServerless && process.env.WRITE_CAMPAIGN_SNAPSHOT === 'true') {
    try {
      const allCampaigns = await db.all('SELECT * FROM campaigns');
      if (allCampaigns && allCampaigns.length > 1000) {
        fs.writeFileSync(
          path.join(DB_DIR, 'campaigns.json.tmp'),
          JSON.stringify(allCampaigns, null, 2),
          'utf-8'
        );
        fs.renameSync(path.join(DB_DIR, 'campaigns.json.tmp'), path.join(DB_DIR, 'campaigns.json'));
        console.log(`[DB-Backup] Successfully wrote ${allCampaigns.length} campaigns snapshot to campaigns.json`);
      }
    } catch (err: any) {
      console.error('[DB-Backup] Failed to write campaigns snapshot:', err.message);
    }
  }

  return { inserted, updated };
}

// 크롤링 로그 기록 저장
export async function logCrawling(targetSite: string, status: 'SUCCESS' | 'EMPTY' | 'FAILED', collectedCount: number, errorMessage?: string): Promise<void> {
  try {
    const db = await getDB();
    await db.run(
      `INSERT INTO crawling_logs (targetSite, status, collectedCount, errorMessage, executedAt) 
       VALUES (?, ?, ?, ?, ?)`,
      [targetSite, status, collectedCount, errorMessage || null, new Date().toISOString()]
    );
  } catch (error) {
    console.error('Failed to log crawling history:', error);
  }
}

export interface CrawlingHealth {
  targetSite: string;
  status: 'SUCCESS' | 'EMPTY' | 'FAILED';
  collectedCount: number;
  errorMessage: string | null;
  executedAt: string;
}

export async function getCrawlingHealth(): Promise<CrawlingHealth[]> {
  const db = await getDB();
  return db.all<CrawlingHealth[]>(`
    SELECT l.targetSite, l.status, l.collectedCount, l.errorMessage, l.executedAt
    FROM crawling_logs l
    INNER JOIN (
      SELECT targetSite, MAX(id) AS latestId
      FROM crawling_logs
      GROUP BY targetSite
    ) latest ON latest.latestId = l.id
    ORDER BY l.targetSite ASC
  `);
}

export interface KeywordCrawlLog {
  keyword: string;
  targetSite: string;
  status: 'SUCCESS' | 'EMPTY' | 'FAILED';
  collectedCount: number;
  matchedCount: number;
  durationMs: number;
  errorMessage?: string;
}

export type KeywordCrawlSourceInput = Omit<KeywordCrawlLog, 'keyword' | 'matchedCount'> & {
  matchedCount?: number;
};

export interface KeywordCrawlAudit extends Omit<KeywordCrawlLog, 'keyword' | 'errorMessage'> {
  errorMessage: string | null;
  executedAt: string;
}

/** Persist source evidence for a user-triggered keyword crawl, retaining 30 days. */
export async function logKeywordCrawl(keyword: string, sources: readonly KeywordCrawlSourceInput[]): Promise<void> {
  const normalized = keyword.trim().toLowerCase();
  if (!normalized || !sources.length) return;
  try {
    await serializeWrite(async () => {
      const db = await getDB();
      const executedAt = new Date().toISOString();
      for (const source of sources) {
        await db.run(
          `INSERT INTO keyword_crawl_logs
           (keyword, targetSite, status, collectedCount, matchedCount, durationMs, errorMessage, executedAt)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [normalized, source.targetSite, source.status, source.collectedCount, source.matchedCount || 0, source.durationMs, source.errorMessage || null, executedAt],
        );
      }
      await db.run("DELETE FROM keyword_crawl_logs WHERE datetime(executedAt) < datetime('now', '-30 days')");
    });
  } catch (error) {
    // Telemetry must never turn an otherwise successful collection into a user-visible failure.
    console.error('Failed to log keyword crawl audit:', error);
  }
}

export async function getLatestKeywordCrawlAudit(keyword: string): Promise<KeywordCrawlAudit[]> {
  const normalized = keyword.trim().toLowerCase();
  if (!normalized) return [];
  const db = await getDB();
  const latest = await db.get<{ executedAt: string }>(
    'SELECT MAX(executedAt) AS executedAt FROM keyword_crawl_logs WHERE keyword = ?', [normalized],
  );
  if (!latest?.executedAt) return [];
  return db.all<KeywordCrawlAudit[]>(
    `SELECT targetSite, status, collectedCount, matchedCount, durationMs, errorMessage, executedAt
     FROM keyword_crawl_logs WHERE keyword = ? AND executedAt = ? ORDER BY targetSite ASC`,
    [normalized, latest.executedAt],
  );
}

export interface KeywordSourceCoverage {
  targetSite: string;
  totalRuns: number;
  successRuns: number;
  emptyRuns: number;
  failedRuns: number;
  matchingRuns: number;
  collectedCount: number;
  matchedCount: number;
  averageDurationMs: number;
  lastExecutedAt: string;
}

/** Aggregate the retained keyword audits without treating a valid zero-match as a failure. */
export async function getKeywordSourceCoverage(): Promise<KeywordSourceCoverage[]> {
  const db = await getDB();
  return db.all<KeywordSourceCoverage[]>(`
    SELECT targetSite,
      COUNT(*) AS totalRuns,
      SUM(CASE WHEN status = 'SUCCESS' THEN 1 ELSE 0 END) AS successRuns,
      SUM(CASE WHEN status = 'EMPTY' THEN 1 ELSE 0 END) AS emptyRuns,
      SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failedRuns,
      SUM(CASE WHEN matchedCount > 0 THEN 1 ELSE 0 END) AS matchingRuns,
      SUM(collectedCount) AS collectedCount,
      SUM(matchedCount) AS matchedCount,
      ROUND(AVG(durationMs)) AS averageDurationMs,
      MAX(executedAt) AS lastExecutedAt
    FROM keyword_crawl_logs
    GROUP BY targetSite
    ORDER BY failedRuns DESC, matchingRuns DESC, targetSite ASC
  `);
}

// 🔑 회원 정보 Upsert
export async function upsertUser(user: Omit<User, 'createdAt' | 'updatedAt'>): Promise<User> {
  const db = await getDB();
  const now = new Date().toISOString();
  const existing = await db.get('SELECT id, createdAt FROM users WHERE id = ?', [user.id]);

  if (existing) {
    await db.run(
      `UPDATE users SET name = ?, email = ?, avatar = ?, provider = ?, updatedAt = ? WHERE id = ?`,
      [user.name, user.email, user.avatar, user.provider, now, user.id]
    );
    return {
      ...user,
      createdAt: existing.createdAt,
      updatedAt: now
    };
  } else {
    await db.run(
      `INSERT INTO users (id, name, email, avatar, provider, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [user.id, user.name, user.email, user.avatar, user.provider, now, now]
    );
    return {
      ...user,
      createdAt: now,
      updatedAt: now
    };
  }
}

// 🔑 회원 북마크 목록 조회
export async function getUserBookmarks(userId: string): Promise<string[]> {
  const db = await getDB();
  const rows = await db.all<{ campaignId: string }[]>(
    'SELECT campaignId FROM user_bookmarks WHERE userId = ?',
    [userId]
  );
  return rows.map(r => r.campaignId);
}

// 🔑 회원 북마크 토글 (추가/삭제)
export async function toggleUserBookmark(userId: string, campaignId: string): Promise<{ active: boolean }> {
  const db = await getDB();
  const existing = await db.get(
    'SELECT 1 FROM user_bookmarks WHERE userId = ? AND campaignId = ?',
    [userId, campaignId]
  );

  if (existing) {
    await db.run(
      'DELETE FROM user_bookmarks WHERE userId = ? AND campaignId = ?',
      [userId, campaignId]
    );
    return { active: false };
  } else {
    await db.run(
      'INSERT INTO user_bookmarks (userId, campaignId) VALUES (?, ?)',
      [userId, campaignId]
    );
    return { active: true };
  }
}

// 🔑 검색 로그 기록 저장
// 🔑 검색 유효성 검증 및 오타/어뷰징 방지 필터
export function isValidSearchKeyword(keyword: string): boolean {
  const trimmed = keyword.trim().toLowerCase();
  if (trimmed.length < 2) return false;

  // 완성되지 않은 개별 자음/모음 오타 포함 시 완전 차단 (예: 디ㅓㄴ의여왕, 강나ㅁ, ㄹㅂㄴㅌ)
  if (/[ㄱ-ㅎㅏ-ㅣ]/.test(trimmed)) return false;

  // 의미 없는 테스트/어뷰징 키워드 필터링
  const junkList = ['test', 'dummy', 'mock', 'asdf', 'qwer', '1234', 'aaa', 'bbb', 'ccc', '테스트', '더미', '목업'];
  if (junkList.includes(trimmed)) return false;

  return true;
}

// 🔑 인기 검색어 포백 시드 목록 (유기적 검색 기록이 부족할 때 자연스럽게 보완해줄 검증된 인기 키워드 10종)
const DEFAULT_TRENDING_SEED = [
  '강남맛집', '홍대맛집', '성수카페', '제주도숙박', '밀키트',
  '피부관리', '수원맛집', '속눈썹', '삼겹살', '스튜디오'
];

export async function logSearchQuery(keyword: string, hasResults: boolean = true): Promise<void> {
  const trimmed = keyword.trim();
  if (!trimmed || !hasResults || !isValidSearchKeyword(trimmed)) return;

  const isServerless = !!(process.env.VERCEL || process.env.NOW_BUILDER);

  if (isServerless) {
    globalRef.memoryLogs.push({
      keyword: trimmed,
      searchedAt: new Date().toISOString()
    });
    if (globalRef.memoryLogs.length > 500) {
      globalRef.memoryLogs = globalRef.memoryLogs.slice(-300);
    }
    return;
  }

  try {
    const db = await getDB();
    await db.run(
      'INSERT INTO search_logs (keyword, searchedAt) VALUES (?, ?)',
      [trimmed, new Date().toISOString()]
    );
  } catch (error) {
    console.error('Failed to log search query:', error);
  }
}

// 🔑 실시간 인기 검색어 랭킹 조회 (오타/어뷰징 방지 필터링 + 디폴트 10종 보강)
export async function getTrendingKeywords(): Promise<{ word: string; count: number }[]> {
  const isServerless = !!(process.env.VERCEL || process.env.NOW_BUILDER);
  let organicList: { word: string; count: number }[] = [];

  if (isServerless) {
    const oneDayAgo = Date.now() - 24 * 60 * 60 * 1000;
    const activeLogs = globalRef.memoryLogs.filter((l: any) => Date.parse(l.searchedAt) >= oneDayAgo && isValidSearchKeyword(l.keyword));
    
    const countsMap = new Map<string, number>();
    activeLogs.forEach((l: any) => {
      countsMap.set(l.keyword, (countsMap.get(l.keyword) || 0) + 1);
    });
    
    organicList = Array.from(countsMap.entries())
      .map(([word, count]) => ({ word, count }))
      .sort((a, b) => b.count - a.count);
  } else {
    try {
      const db = await getDB();
      const rows = await db.all<{ keyword: string; cnt: number }[]>(
        "SELECT keyword, COUNT(*) as cnt FROM search_logs WHERE datetime(searchedAt) >= datetime('now', '-1 day') GROUP BY keyword ORDER BY cnt DESC LIMIT 20"
      );
      organicList = rows
        .filter(r => isValidSearchKeyword(r.keyword))
        .map(r => ({ word: r.keyword, count: r.cnt }));
    } catch (error) {
      console.error('Failed to get trending keywords:', error);
    }
  }

  const ranked = organicList.slice(0, 10);
  const existing = new Set(ranked.map(item => item.word.trim().toLowerCase()));

  for (const word of DEFAULT_TRENDING_SEED) {
    if (ranked.length >= 10) break;
    const normalized = word.toLowerCase();
    if (existing.has(normalized)) continue;
    ranked.push({ word, count: 0 });
    existing.add(normalized);
  }

  return ranked;
}

export type TrendingKeyword = {
  word: string;
  count: number;
  rank: number;
  tagType: 'new' | 'up' | 'down' | 'same';
  tagLabel: string;
  isNew: boolean;
};

// Compare the current ranking with the last response saved by this instance.
// Seed words are only a no-data fallback and never presented as newly trending.
export async function getTrendingKeywordsWithChanges(): Promise<TrendingKeyword[]> {
  const ranked = await getTrendingKeywords();
  const isServerless = !!(process.env.VERCEL || process.env.NOW_BUILDER);
  const previous = new Map<string, number>();

  if (isServerless) {
    const snapshots = globalRef.trendingRankSnapshots || {};
    Object.entries(snapshots).forEach(([word, rank]) => previous.set(word, Number(rank)));
    globalRef.trendingRankSnapshots = Object.fromEntries(ranked.map((item, index) => [item.word, index + 1]));
  } else {
    const db = await getDB();
    const rows = await db.all<{ keyword: string; rank: number }[]>('SELECT keyword, rank FROM trending_rank_snapshots');
    rows.forEach(row => previous.set(row.keyword, row.rank));
    await serializeWrite(async () => {
      await db.exec('BEGIN IMMEDIATE');
      try {
        await db.run('DELETE FROM trending_rank_snapshots');
        const seenAt = new Date().toISOString();
        for (let index = 0; index < ranked.length; index += 1) {
          await db.run('INSERT INTO trending_rank_snapshots (keyword, rank, seenAt) VALUES (?, ?, ?)', [ranked[index].word, index + 1, seenAt]);
        }
        await db.exec('COMMIT');
      } catch (error) {
        await db.exec('ROLLBACK');
        throw error;
      }
    });
  }

  return ranked.map((item, index) => {
    const rank = index + 1;
    const priorRank = previous.get(item.word);
    const isOrganic = item.count > 0;
    if (isOrganic && priorRank === undefined) return { ...item, rank, tagType: 'new', tagLabel: 'NEW', isNew: true };
    if (isOrganic && priorRank && priorRank > rank) return { ...item, rank, tagType: 'up', tagLabel: `▲ ${priorRank - rank}`, isNew: false };
    if (isOrganic && priorRank && priorRank < rank) return { ...item, rank, tagType: 'down', tagLabel: `▼ ${rank - priorRank}`, isNew: false };
    return { ...item, rank, tagType: 'same', tagLabel: '-', isNew: false };
  });
}

export async function getTotalCampaignCount(): Promise<number> {
  if (process.env.VERCEL || process.env.NOW_BUILDER) return (await queryCampaigns({})).length;
  const row = await (await getDB()).get<{ count: number }>("SELECT COUNT(*) AS count FROM campaigns WHERE (endDate >= ? OR (endDate = '' AND datetime(updatedAt) >= datetime('now', '-2 days')))", [koreanDate()]);
  return row?.count ?? 0;
}

export async function getCampaignById(id: string): Promise<Campaign | undefined> {
  if (process.env.VERCEL || process.env.NOW_BUILDER) {
    await queryCampaigns({});
    return globalRef.memoryCampaigns.find((c: Campaign) => c.id === id);
  }
  return (await getDB()).get<Campaign>('SELECT * FROM campaigns WHERE id = ?', [id]);
}

/**
 * Geocoding is intentionally restricted to rows that contain an address hint.
 * The archive can be very large; walking every region-only record would delay
 * useful exact pins without improving map accuracy.
 */
export async function getCampaignsWithoutCoordinates(limit = 100): Promise<Campaign[]> {
  const boundedLimit = Math.max(1, Math.min(500, Math.floor(limit)));
  if (process.env.VERCEL || process.env.NOW_BUILDER) {
    await queryCampaigns({});
    return globalRef.memoryCampaigns.filter((campaign: Campaign) =>
      (!Number.isFinite(campaign.latitude) || !Number.isFinite(campaign.longitude))
      && !campaign.geocodeStatus
      && /주소\s*[:：][\s\S]*(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주)/.test(campaign.mission || ''),
    ).slice(0, boundedLimit);
  }
  return (await getDB()).all<Campaign[]>(
    `SELECT * FROM campaigns
     WHERE (latitude IS NULL OR longitude IS NULL) AND geocodeStatus IS NULL
       AND (
         (mission LIKE '%주소:%' OR mission LIKE '%주소：%')
         AND (mission LIKE '%서울%' OR mission LIKE '%부산%' OR mission LIKE '%대구%' OR mission LIKE '%인천%' OR mission LIKE '%광주%' OR mission LIKE '%대전%' OR mission LIKE '%울산%' OR mission LIKE '%세종%' OR mission LIKE '%경기%' OR mission LIKE '%강원%' OR mission LIKE '%충북%' OR mission LIKE '%충남%' OR mission LIKE '%전북%' OR mission LIKE '%전남%' OR mission LIKE '%경북%' OR mission LIKE '%경남%' OR mission LIKE '%제주%')
       )
     ORDER BY updatedAt DESC LIMIT ?`,
    [boundedLimit],
  );
}

/** Metadata enrichment must not modify updatedAt: that timestamp is crawler evidence. */
export async function saveCampaignCoordinates(id: string, coordinates: Coordinates): Promise<void> {
  if (process.env.VERCEL || process.env.NOW_BUILDER) {
    await queryCampaigns({});
    const campaign = globalRef.memoryCampaigns.find((value: Campaign) => value.id === id);
    if (campaign) Object.assign(campaign, coordinates, { geocodedAt: new Date().toISOString(), geocodeStatus: 'verified' });
    return;
  }
  await serializeWrite(async () => {
    const db = await getDB();
    await db.run(
      `UPDATE campaigns SET latitude = ?, longitude = ?, geocodedAddress = ?, geocodedAt = ?, geocodeStatus = 'verified' WHERE id = ?`,
      [coordinates.latitude, coordinates.longitude, coordinates.address, new Date().toISOString(), id],
    );
  });
}

export async function recordCampaignGeocodeStatus(id: string, status: 'no-address' | 'not-found' | 'failed'): Promise<void> {
  if (process.env.VERCEL || process.env.NOW_BUILDER) return;
  await serializeWrite(async () => {
    const db = await getDB();
    await db.run('UPDATE campaigns SET geocodeStatus = ? WHERE id = ?', [status, id]);
  });
}

let dbReady: Promise<Database> | undefined;
export function getDB(): Promise<Database> {
  return dbReady ??= initializeDB().catch(error => { dbReady = undefined; dbInstance = null; throw error; });
}

export interface KeywordBlogSnapshot {
  observedOn: string;
  totalPosts: number;
  samplePosts: number;
  sampleDays: number;
}

export async function getKeywordBlogSnapshots(keyword: string, limit = 31): Promise<KeywordBlogSnapshot[]> {
  if (process.env.VERCEL || process.env.NOW_BUILDER) return [];
  return (await getDB()).all<KeywordBlogSnapshot[]>(
    'SELECT observedOn, totalPosts, samplePosts, sampleDays FROM keyword_blog_snapshots WHERE keyword = ? ORDER BY observedOn DESC LIMIT ?',
    [keyword, Math.max(1, Math.min(90, limit))],
  );
}

export function recordKeywordBlogSnapshot(keyword: string, snapshot: KeywordBlogSnapshot): Promise<void> {
  if (process.env.VERCEL || process.env.NOW_BUILDER) return Promise.resolve();
  return serializeWrite(async () => {
    const db = await getDB();
    await db.run(
      `INSERT INTO keyword_blog_snapshots (keyword, observedOn, totalPosts, samplePosts, sampleDays)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(keyword, observedOn) DO UPDATE SET
         totalPosts = excluded.totalPosts, samplePosts = excluded.samplePosts, sampleDays = excluded.sampleDays`,
      [keyword, snapshot.observedOn, snapshot.totalPosts, snapshot.samplePosts, snapshot.sampleDays],
    );
  });
}
export function insertOrUpdateCampaigns(campaigns: Campaign[]): Promise<{ inserted: number; updated: number }> {
  return serializeWrite(async () => {
    if (!process.env.VERCEL && !process.env.NOW_BUILDER) await getDB();
    else await queryCampaigns({});
    return writeCampaigns(campaigns);
  });
}
