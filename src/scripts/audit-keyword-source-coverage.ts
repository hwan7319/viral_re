import { loadEnvConfig } from '@next/env';

// This report reads the persisted 30-day audit trail; it never calls partner sites.
loadEnvConfig(process.cwd(), false);

async function main() {
  const { getKeywordSourceCoverage } = await import('../lib/db');
  const sources = await getKeywordSourceCoverage();
  const totals = sources.reduce((result, source) => ({
    runs: result.runs + source.totalRuns,
    failedRuns: result.failedRuns + source.failedRuns,
    matchedCount: result.matchedCount + source.matchedCount,
  }), { runs: 0, failedRuns: 0, matchedCount: 0 });
  console.log(JSON.stringify({ generatedAt: new Date().toISOString(), totals, sources }, null, 2));
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
