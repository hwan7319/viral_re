/**
 * Clears known false location labels only when DinnerQueen's own current
 * parser identifies the title bracket as a brand label rather than a region.
 * Dry-run by default; use APPLY=true after reviewing the printed IDs.
 */
import { getDB } from '../lib/db';
import { extractDinnerQueenLocation } from '../lib/scrapers/search/dinnerqueen';
import { koreanDate } from '../lib/campaign-values';

async function main() {
  const db = await getDB();
  const includeAll = process.env.ALL === 'true';
  const rows = await db.all<Array<{ id: string; title: string; location: string }>>(
    `SELECT id, title, location FROM campaigns
     WHERE targetSite = '디너의여왕' AND location IS NOT NULL AND TRIM(location) != ''
       ${includeAll ? '' : "AND (endDate >= ? OR (endDate = '' AND datetime(updatedAt) >= datetime('now', '-2 days')))"}`,
    includeAll ? [] : [koreanDate()],
  );
  const invalid = rows.filter(row => {
    const bracket = row.title.match(/\[([^\]]+)\]/)?.[1]?.trim();
    return !!bracket && row.location === bracket && !extractDinnerQueenLocation(row.title);
  });
  const apply = process.env.APPLY === 'true';
  if (apply) {
    for (const row of invalid) await db.run('UPDATE campaigns SET location = NULL WHERE id = ?', [row.id]);
  }
  console.log(JSON.stringify({ mode: apply ? 'applied' : 'dry-run', scope: includeAll ? 'all' : 'active', checked: rows.length, cleared: invalid.length, samples: invalid.slice(0, 20) }, null, 2));
}

main().catch(error => { console.error(error); process.exitCode = 1; });

export {};
