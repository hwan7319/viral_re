import type { Campaign } from './db';

export type SourceQuality = {
  received: number;
  uniqueIds: number;
  coreComplete: number;
  warnings: string[];
};

/**
 * Source-specific fields such as a deadline are often legitimately absent.
 * This gate therefore checks only structural regressions that make a sync
 * unsafe: duplicate identities, invalid core records, and sharp volume drops.
 */
export function assessSourceQuality(campaigns: readonly Campaign[], previousSuccessfulCount?: number): SourceQuality {
  const uniqueIds = new Set(campaigns.map(campaign => campaign.id).filter(Boolean)).size;
  const coreComplete = campaigns.filter(campaign =>
    Boolean(campaign.id && campaign.title?.trim() && campaign.campaignUrl && /^https?:\/\//.test(campaign.campaignUrl)),
  ).length;
  const warnings: string[] = [];

  if (uniqueIds !== campaigns.length) warnings.push(`duplicate IDs: ${campaigns.length - uniqueIds}`);
  if (coreComplete !== campaigns.length) warnings.push(`invalid core fields: ${campaigns.length - coreComplete}`);

  // Tiny lists fluctuate naturally. Alert only if a previously meaningful
  // public list falls by at least half, which is usually a markup/API change.
  if (previousSuccessfulCount && previousSuccessfulCount >= 10 && campaigns.length * 2 < previousSuccessfulCount) {
    warnings.push(`volume drop: ${previousSuccessfulCount} -> ${campaigns.length}`);
  }

  return { received: campaigns.length, uniqueIds, coreComplete, warnings };
}

export function qualityWarningMessage(quality: SourceQuality): string | undefined {
  return quality.warnings.length ? `QUALITY_WARNING: ${quality.warnings.join('; ')}` : undefined;
}
