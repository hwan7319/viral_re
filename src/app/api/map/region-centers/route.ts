import { NextRequest, NextResponse } from 'next/server';
import { resolveRegionCenters } from '@/lib/region-centers';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as { locations?: unknown; preferredLocations?: unknown };
    const locations = Array.isArray(body.locations) ? body.locations.filter((value): value is string => typeof value === 'string' && value.length <= 120) : [];
    const preferredLocations = Array.isArray(body.preferredLocations) ? body.preferredLocations.filter((value): value is string => typeof value === 'string' && value.length <= 80).slice(0, 12) : [];
    if (locations.length > 80) return NextResponse.json({ success: false, error: 'Too many locations' }, { status: 400 });
    return NextResponse.json({ success: true, centers: await resolveRegionCenters(locations, preferredLocations) });
  } catch {
    return NextResponse.json({ success: false, error: '지역 중심 좌표를 확인하지 못했습니다.' }, { status: 400 });
  }
}
