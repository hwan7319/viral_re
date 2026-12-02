import { loadEnvConfig } from '@next/env';
import { koreanDate } from '../lib/campaign-values';
import { classifyCampaignShadow } from '../lib/category-engine';

// Standalone scripts do not get Next.js' normal environment bootstrap.
// Load production configuration before db.ts resolves DATA_DIR.
loadEnvConfig(process.cwd(), false);

type Row = {
  id: string; targetSite: string; title: string; description: string; mission?: string;
  sourceCategory?: string; campaignUrl?: string; dataSource?: 'list' | 'detail' | 'api'; category: string;
};

async function main() {
  // db.ts resolves DATA_DIR at module evaluation time, so it must be imported
  // after the standalone environment bootstrap above.
  const { getDB } = await import('../lib/db');
  const db = await getDB();
  const shadowedOnly = process.argv.includes('--shadowed');
  const rows = await db.all<Row[]>(
    shadowedOnly
      ? `SELECT id, targetSite, title, description, mission, sourceCategory, campaignUrl, dataSource, category
           FROM campaigns
           WHERE categoryEngineVersion LIKE ?`
      : `SELECT id, targetSite, title, description, mission, sourceCategory, campaignUrl, dataSource, category
           FROM campaigns
           WHERE endDate >= ? OR (endDate = '' AND updatedAt >= datetime('now', '-48 hours'))`,
    shadowedOnly ? ['shadow-v%'] : [koreanDate()],
  );
  const bySource: Record<string, { total: number; changed: number; lowConfidence: number; oldEtc: number; newEtc: number }> = {};
  const samples: Array<{ id: string; targetSite: string; old: string; next: string; score: number; reasons: string[] }> = [];
  const promotionCandidates: Array<{ id: string; targetSite: string; old: string; next: string; score: number; reasons: string[]; title: string; sourceCategory?: string; campaignUrl?: string }> = [];
  const unresolvedByLegacy: Record<string, number> = {};
  for (const row of rows) {
    const next = classifyCampaignShadow({ ...row, legacyCategory: row.category });
    const bucket = bySource[row.targetSite] ||= { total: 0, changed: 0, lowConfidence: 0, oldEtc: 0, newEtc: 0 };
    bucket.total++;
    if (row.category !== next.category) {
      bucket.changed++;
      if (samples.length < 100) samples.push({ id: row.id, targetSite: row.targetSite, old: row.category, next: next.category, score: next.score, reasons: next.reasons });
      if (next.score >= 0.9 && next.category !== 'etc') {
        promotionCandidates.push({ id: row.id, targetSite: row.targetSite, old: row.category, next: next.category, score: next.score, reasons: next.reasons, title: row.title, sourceCategory: row.sourceCategory, campaignUrl: row.campaignUrl });
      }
    }
    if (next.score < 0.76) bucket.lowConfidence++;
    if (row.category === 'etc' || row.category === 'general') bucket.oldEtc++;
    if (next.category === 'etc') {
      bucket.newEtc++;
      const key = `${row.targetSite} | ${row.category || '(empty)'}`;
      unresolvedByLegacy[key] = (unresolvedByLegacy[key] || 0) + 1;
    }
  }
  const unresolved = Object.entries(unresolvedByLegacy)
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count);
  console.log(JSON.stringify({ mode: 'shadow', scope: shadowedOnly ? 'shadowed' : 'active', examined: rows.length, bySource, unresolved, samples, promotionCandidates }, null, 2));
}

main().catch(error => { console.error(error); process.exit(1); });
