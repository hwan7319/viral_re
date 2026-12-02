import { NextResponse } from 'next/server';
import { getCrawlingHealth, getKeywordSourceCoverage } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET() {
  const [sources, keywordCoverage] = await Promise.all([getCrawlingHealth(), getKeywordSourceCoverage()]);
  return NextResponse.json({
    sources,
    keywordCoverage,
    healthy: sources.length > 0 && sources.every(source => source.status === 'SUCCESS'),
    generatedAt: new Date().toISOString(),
  }, { headers: { 'Cache-Control': 'no-store' } });
}
