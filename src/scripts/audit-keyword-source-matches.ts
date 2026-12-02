import { loadEnvConfig } from '@next/env';

// Keep CLI audits on the same persistent database configuration as Next.js.
loadEnvConfig(process.cwd(), false);

async function main() {
  const keyword = process.argv.slice(2).join(' ').trim();
  if (!keyword) throw new Error('Usage: npm run audit:sources:keyword -- <keyword>');

  const { collectCampaignsWithReport } = await import('../lib/crawler-parallel');
  const { sources } = await collectCampaignsWithReport(keyword);
  const summary = sources.map(source => ({
    targetSite: source.targetSite,
    status: source.status,
    collectedCount: source.collectedCount,
    matchedCount: source.matchedCount ?? 0,
    durationMs: source.durationMs,
    errorMessage: source.errorMessage || null,
  }));
  const totals = summary.reduce((result, source) => ({
    collectedCount: result.collectedCount + source.collectedCount,
    matchedCount: result.matchedCount + source.matchedCount,
    failedSources: result.failedSources + (source.status === 'FAILED' ? 1 : 0),
  }), { collectedCount: 0, matchedCount: 0, failedSources: 0 });
  console.log(JSON.stringify({ keyword, totals, sources: summary }, null, 2));
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
