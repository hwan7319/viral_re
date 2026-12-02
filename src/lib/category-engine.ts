import { resolveCampaignCategory, type CategoryEvidence } from './category_classifier';

export const CATEGORY_ENGINE_VERSION = 'shadow-v3';

const PARENT: Record<string, string> = {
  'food-korean': 'food', 'food-western': 'food', 'food-japanese': 'food', 'food-chinese': 'food', 'food-restaurant': 'food', 'food-cafe': 'food', 'food-pub': 'food', 'food-snack': 'food', 'food-meat': 'food', 'food-omakase': 'food',
  'beauty-cosmetics': 'beauty', 'beauty-salon': 'beauty', 'beauty-spa': 'beauty', 'beauty-body': 'beauty', 'health-fitness': 'beauty', 'health-food': 'beauty', 'health-medical': 'beauty',
  accommodation: 'travel', culture: 'travel', hobby: 'travel',
  'fashion-clothing': 'life', 'fashion-accessory': 'life', 'life-goods': 'life', 'life-appliances': 'life', 'life-auto': 'life', 'health-fresh': 'life', baby: 'life', pet: 'life', book: 'life',
};
const TAG_RULES: Array<[RegExp, string]> = [
  [/(?:배송|택배|재택|전국)/, '배송'], [/(?:방문|매장|식사)/, '방문'], [/(?:반려견|반려묘|애견|펫)/, '반려동물'],
  [/(?:릴스|인스타)/, '인스타그램'], [/(?:유튜브|쇼츠)/, '유튜브'], [/(?:쿠팡|구매평)/, '구매평'],
];
const SCORE: Record<CategoryEvidence, number> = { 'source-category': 0.98, 'detail-text': 0.9, 'list-text': 0.76, title: 0.62, unclassified: 0, legacy: 0.2 };
const SAFE_LEGACY_CATEGORIES = new Set([
  ...Object.keys(PARENT),
  'food', 'beauty', 'travel', 'life', 'service-fortune', 'food-foreign',
]);
// Compatibility keys still exist in older campaign rows and the filter map.
// They are exact aliases, not text-based guesses.
const LEGACY_CATEGORY_ALIASES: Record<string, string> = {
  'beauty-cosmetic': 'beauty-cosmetics',
  'beauty-hair': 'beauty-salon',
  'beauty-skin': 'beauty-spa',
  'travel-leisure': 'travel',
  'travel-stay': 'accommodation',
};

export type CategoryEngineResult = { category: string; parent: string; tags: string[]; score: number; reasons: string[]; version: string };

/** Source-agnostic shadow classifier. It does not change the visible category. */
export function classifyCampaignShadow(input: { title?: string; description?: string; mission?: string; sourceCategory?: string; legacyCategory?: string; dataSource?: 'list' | 'detail' | 'api' }): CategoryEngineResult {
  const text = `${input.title || ''} ${input.description || ''} ${input.mission || ''}`;
  const detailText = `${input.description || ''} ${input.mission || ''}`;
  const source = resolveCampaignCategory({ rawCategories: input.sourceCategory ? [input.sourceCategory] : [] });
  const title = resolveCampaignCategory({ title: input.title });
  const detail = resolveCampaignCategory({ description: detailText });
  const hasTitleCategory = title.category !== 'etc';
  const hasDetailCategory = detail.category !== 'etc';
  // A concrete source taxonomy is the only standalone high-confidence signal.
  // Detail pages often include navigation, legal copy, or related campaigns;
  // do not let those words override an authored campaign title.
  const initial = source.evidence === 'source-category'
    ? source
    : hasTitleCategory
      ? {
          ...title,
          evidence: hasDetailCategory && title.category === detail.category && (input.dataSource === 'detail' || input.dataSource === 'api')
            ? 'detail-text' as const
            : 'list-text' as const,
        }
      : hasDetailCategory
        ? { ...detail, evidence: 'list-text' as const }
        : detail;
  // Older rows can have a proven category but no longer retain enough source
  // text to classify again. Preserve that safe category as low-confidence
  // evidence rather than manufacturing a new `etc` result.
  const legacyCategory = input.legacyCategory ? (LEGACY_CATEGORY_ALIASES[input.legacyCategory] || input.legacyCategory) : '';
  const resolved = initial.evidence === 'unclassified' && SAFE_LEGACY_CATEGORIES.has(legacyCategory)
    ? { ...initial, category: legacyCategory, evidence: 'legacy' as const }
    : initial;
  const tags = [...new Set(TAG_RULES.filter(([rule]) => rule.test(text)).map(([, tag]) => tag))];
  const parent = PARENT[resolved.category] || resolved.category;
  return { category: resolved.category, parent, tags, score: SCORE[resolved.evidence], reasons: [resolved.evidence, ...(input.sourceCategory ? ['source-category-present'] : [])], version: CATEGORY_ENGINE_VERSION };
}
