'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Campaign } from '@/lib/db';
import styles from './NearbyCampaignMap.module.css';

declare global {
  interface Window {
    naver?: any;
  }
}

type Point = { lat: number; lng: number };
type LocatedCampaign = Campaign & { point: Point; pointPrecision: 'exact' | 'region'; distanceKm: number | undefined };
type MapPin = { point: Point; campaigns: LocatedCampaign[] };
type RegionCenterResponse = { location: string; latitude: number; longitude: number; address: string };

const NEARBY_PAGE_SIZE = 10;
const locationKey = (location: string) => location.replace(/[\[\]()]/g, ' ').replace(/\s+/g, ' ').trim();

const pointForCampaign = (campaign: Campaign, regionCenters: Map<string, Point>): { point: Point; pointPrecision: 'exact' | 'region' } | null => {
  if (Number.isFinite(campaign.latitude) && Number.isFinite(campaign.longitude)) {
    return { point: { lat: Number(campaign.latitude), lng: Number(campaign.longitude) }, pointPrecision: 'exact' };
  }
  const point = campaign.location ? regionCenters.get(locationKey(campaign.location)) : undefined;
  return point ? { point, pointPrecision: 'region' } : null;
};

const distanceKm = (from: Point, to: Point) => {
  const rad = (value: number) => value * Math.PI / 180;
  const earthRadiusKm = 6371;
  const dLat = rad(to.lat - from.lat);
  const dLng = rad(to.lng - from.lng);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(from.lat)) * Math.cos(rad(to.lat)) * Math.sin(dLng / 2) ** 2;
  return earthRadiusKm * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

const escapeHtml = (value: string) => value.replace(/[&<>'"]/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;',
}[character] || character));

const markerPreviewHtml = (pin: MapPin) => {
  const visible = pin.campaigns.slice(0, 5);
  const restCount = pin.campaigns.length - visible.length;
  return `<div style="width:260px;padding:12px 13px;font-family:system-ui,sans-serif;color:#172033">
    <strong style="display:block;font-size:13px;margin-bottom:7px">${escapeHtml(pin.campaigns[0].location || '근처')} 체험단 ${pin.campaigns.length}건</strong>
    ${pin.campaigns.some(campaign => campaign.pointPrecision === 'region') ? '<span style="display:block;margin:-3px 0 7px;color:#64748b;font-size:11px">지역 중심 기준 · 상세 주소는 원본 공고 확인</span>' : ''}
    <ul style="margin:0;padding:0;list-style:none">${visible.map(campaign => `<li style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:4px 0;border-top:1px solid #eef0f5;font-size:12px">${escapeHtml(campaign.title)}</li>`).join('')}</ul>
    <span style="display:block;margin-top:7px;color:#6366f1;font-size:11px;font-weight:700">핀을 클릭해 공고 목록 보기${restCount > 0 ? ` · 외 ${restCount}건` : ''}</span>
  </div>`;
};

let naverScriptPromise: Promise<void> | null = null;

function loadNaverMap(clientId: string) {
  if (window.naver?.maps) return Promise.resolve();
  if (naverScriptPromise) return naverScriptPromise;
  naverScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    // Maps' current unified NCP console authenticates Web Dynamic Map with
    // ncpKeyId. ncpClientId is only accepted by the legacy endpoint.
    script.src = `https://oapi.map.naver.com/openapi/v3/maps.js?ncpKeyId=${encodeURIComponent(clientId)}`;
    script.async = true;
    script.dataset.naverMapSdk = 'true';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('네이버 지도 SDK를 불러오지 못했습니다. 등록한 웹 서비스 URL을 확인해 주세요.'));
    document.head.appendChild(script);
  });
  return naverScriptPromise;
}

interface NearbyCampaignMapProps {
  campaigns: Campaign[];
  filters: Record<string, string>;
  onCampaignClick: (campaign: Campaign) => void;
}

export default function NearbyCampaignMap({ campaigns, filters, onCampaignClick }: NearbyCampaignMapProps) {
  const clientId = process.env.NEXT_PUBLIC_NAVER_MAPS_CLIENT_ID;
  const elementRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<any>(null);
  const markersRef = useRef<any[]>([]);
  const infoWindowsRef = useRef<any[]>([]);
  const mapEventListenersRef = useRef<any[]>([]);
  // Map panning and zooming are controlled by the visitor. These refs are
  // deliberately one-shot so ordinary React updates never snap the map back.
  const shouldFocusUserRef = useRef(false);
  const shouldFitInitialBoundsRef = useRef(true);
  const [userPoint, setUserPoint] = useState<Point | null>(null);
  const [searchPoint, setSearchPoint] = useState<Point | null>(null);
  const [pendingMapPoint, setPendingMapPoint] = useState<Point | null>(null);
  const [locationState, setLocationState] = useState<'idle' | 'loading' | 'granted' | 'denied'>('idle');
  const [mapError, setMapError] = useState<string | null>(null);
  const [radiusKm, setRadiusKm] = useState<10 | 30 | 50>(30);
  const [currentPage, setCurrentPage] = useState(1);
  const [mapZoom, setMapZoom] = useState(8);
  const [mapCampaigns, setMapCampaigns] = useState<Campaign[]>(campaigns);
  const [isMapResultLoading, setIsMapResultLoading] = useState(false);
  const [regionCenters, setRegionCenters] = useState<Map<string, Point>>(new Map());
  const [isRegionCenterLoading, setIsRegionCenterLoading] = useState(false);
  const [selectedPin, setSelectedPin] = useState<MapPin | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setMapCampaigns(campaigns);
    setIsMapResultLoading(true);
    void (async () => {
      try {
        const all: Campaign[] = [];
        let offset: number | null = 0;
        // The cards load progressively, but a map search must use the same
        // complete condition result set. Cap at 500 for client-map safety.
        while (offset !== null && all.length < 500) {
          const params = new URLSearchParams(filters);
          params.set('crawl', 'false');
          params.set('limit', '300');
          params.set('offset', String(offset));
          const response = await fetch(`/api/campaigns?${params}`, { signal: controller.signal });
          if (!response.ok) throw new Error('Map campaign request failed');
          const page = await response.json() as { data: Campaign[]; nextOffset: number | null };
          all.push(...page.data);
          offset = page.nextOffset;
        }
        if (active) setMapCampaigns(Array.from(new Map(all.map(campaign => [campaign.id, campaign])).values()));
      } catch (error) {
        if (!controller.signal.aborted) console.warn('Map campaign query failed:', error);
      } finally {
        if (active) setIsMapResultLoading(false);
      }
    })();
    return () => { active = false; controller.abort(); };
  }, [filters]);

  useEffect(() => {
    const controller = new AbortController();
    const locations = [...new Set(mapCampaigns
      .filter(campaign => !Number.isFinite(campaign.latitude) || !Number.isFinite(campaign.longitude))
      .map(campaign => campaign.location)
      .filter((location): location is string => !!location && !/전국|온라인|배송|택배/.test(location)))];
    if (!locations.length) {
      setRegionCenters(new Map());
      setIsRegionCenterLoading(false);
      return () => controller.abort();
    }
    setRegionCenters(new Map());
    setIsRegionCenterLoading(true);
    void (async () => {
      try {
        const response = await fetch('/api/map/region-centers', {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            locations: locations.slice(0, 80),
            preferredLocations: (filters.location || '').split(',').map(value => value.trim()).filter(value => value && value !== 'all'),
          }),
        });
        if (!response.ok) throw new Error('Region centre request failed');
        const body = await response.json() as { centers?: RegionCenterResponse[] };
        if (!controller.signal.aborted) {
          setRegionCenters(new Map((body.centers || []).map(center => [locationKey(center.location), { lat: center.latitude, lng: center.longitude }] as const)));
        }
      } catch (error) {
        if (!controller.signal.aborted) console.warn('Map regional centres unavailable:', error);
      } finally {
        if (!controller.signal.aborted) setIsRegionCenterLoading(false);
      }
    })();
    return () => controller.abort();
  }, [mapCampaigns, filters.location]);

  const locatedCampaigns = useMemo<LocatedCampaign[]>(() => {
    const located: LocatedCampaign[] = [];
    mapCampaigns.forEach(campaign => {
      const locatedPoint = pointForCampaign(campaign, regionCenters);
      if (locatedPoint) located.push({ ...campaign, ...locatedPoint, distanceKm: searchPoint ? distanceKm(searchPoint, locatedPoint.point) : undefined });
    });
    return located
      .sort((a, b) => (a.distanceKm ?? Number.MAX_SAFE_INTEGER) - (b.distanceKm ?? Number.MAX_SAFE_INTEGER))
      .slice(0, 500);
  }, [mapCampaigns, regionCenters, searchPoint]);

  // Before the user opts in to location, the map is a broad regional overview.
  // After opt-in, it becomes a real nearby search and never fits the whole
  // country merely because distant campaigns happen to be in the result set.
  const visibleCampaigns = useMemo(() => searchPoint
    ? locatedCampaigns.filter(campaign => (campaign.distanceKm ?? Infinity) <= radiusKm).slice(0, 500)
    : locatedCampaigns.slice(0, 500), [locatedCampaigns, radiusKm, searchPoint]);

  const mapPins = useMemo<MapPin[]>(() => {
    const grouped = new Map<string, MapPin>();
    // Cluster nearby exact-address pins at broad zoom levels. At street zoom
    // the grid becomes precise enough to expose each individual campaign.
    const precision = mapZoom <= 10 ? 10 : mapZoom <= 12 ? 50 : mapZoom <= 14 ? 250 : 10_000;
    visibleCampaigns.forEach(campaign => {
      const key = `${Math.round(campaign.point.lat * precision) / precision}:${Math.round(campaign.point.lng * precision) / precision}`;
      const current = grouped.get(key);
      if (current) current.campaigns.push(campaign);
      else grouped.set(key, { point: campaign.point, campaigns: [campaign] });
    });
    return [...grouped.values()];
  }, [mapZoom, visibleCampaigns]);

  const totalPages = Math.max(1, Math.ceil(visibleCampaigns.length / NEARBY_PAGE_SIZE));
  const isMapAreaSearch = !!(userPoint && searchPoint && distanceKm(userPoint, searchPoint) > 0.2);
  const paginatedCampaigns = useMemo(() => {
    const start = (currentPage - 1) * NEARBY_PAGE_SIZE;
    return visibleCampaigns.slice(start, start + NEARBY_PAGE_SIZE);
  }, [currentPage, visibleCampaigns]);

  useEffect(() => {
    // A changing result count must never leave the list on a page that no
    // longer exists. Explicit searches and radius changes reset to page one.
    setCurrentPage(page => Math.min(page, totalPages));
  }, [totalPages]);

  const focusMapOnUser = useCallback((point: Point) => {
    if (!mapRef.current || !window.naver?.maps) return;
    const maps = window.naver.maps;
    const zoom = radiusKm === 10 ? 12 : radiusKm === 30 ? 11 : 10;
    const focus = () => {
      // Do not use fitBounds here: it can zoom back out to include regional
      // centroids. A nearby search must always remain centred on the user.
      mapRef.current.setCenter(new maps.LatLng(point.lat, point.lng));
      mapRef.current.setZoom(zoom, false);
    };
    focus();
    window.requestAnimationFrame(focus);
  }, [radiusKm]);

  const updateMap = useCallback(async () => {
    if (!clientId || !elementRef.current) return;
    try {
      await loadNaverMap(clientId);
      const maps = window.naver.maps;
      const center = userPoint || mapPins[0]?.point || { lat: 37.5665, lng: 126.9780 };
      if (!mapRef.current) {
        mapRef.current = new maps.Map(elementRef.current, {
          center: new maps.LatLng(center.lat, center.lng),
          zoom: userPoint ? (radiusKm === 10 ? 12 : radiusKm === 30 ? 11 : 10) : 8,
          minZoom: 6,
          maxZoom: 19,
          draggable: true,
          scrollWheel: true,
          disableDoubleTapZoom: false,
          keyboardShortcuts: true,
          zoomControl: true,
          zoomControlOptions: { position: maps.Position.TOP_RIGHT },
        });
        mapEventListenersRef.current.push(maps.Event.addListener(mapRef.current, 'dragend', () => {
          const center = mapRef.current?.getCenter();
          if (center) setPendingMapPoint({ lat: center.lat(), lng: center.lng() });
        }));
        mapEventListenersRef.current.push(maps.Event.addListener(mapRef.current, 'zoom_changed', () => {
          setMapZoom(mapRef.current?.getZoom() || 8);
        }));
      }
      markersRef.current.forEach(marker => marker.setMap(null));
      markersRef.current = [];
      infoWindowsRef.current.forEach(infoWindow => infoWindow.close());
      infoWindowsRef.current = [];
      const userLatLng = userPoint && new maps.LatLng(userPoint.lat, userPoint.lng);
      if (userPoint) {
        markersRef.current.push(new maps.Marker({
          position: userLatLng, map: mapRef.current,
          icon: { content: '<div style="width:20px;height:20px;border-radius:50%;background:#4f46e5;border:4px solid #fff;box-shadow:0 1px 8px rgba(0,0,0,.38)"></div>', anchor: new maps.Point(10, 10) },
          title: '내 현재 위치',
        }));
      }
      const bounds = new maps.LatLngBounds();
      if (userLatLng) bounds.extend(userLatLng);
      mapPins.forEach(pin => {
        const campaign = pin.campaigns[0];
        const label = pin.campaigns.length > 1 ? `♥ ${pin.campaigns.length}` : '♥';
        const marker = new maps.Marker({
          position: new maps.LatLng(pin.point.lat, pin.point.lng), map: mapRef.current,
          icon: { content: `<div style="min-width:26px;height:26px;padding:0 7px;border-radius:13px;background:#ec4899;border:2px solid #fff;color:#fff;font:700 12px/22px system-ui;text-align:center;box-shadow:0 2px 8px rgba(0,0,0,.28)">${label}</div>`, anchor: new maps.Point(20, 13) },
          title: pin.campaigns.length > 1 ? `${campaign.location || '지역'} 체험단 ${pin.campaigns.length}건` : campaign.title,
        });
        const infoWindow = new maps.InfoWindow({ content: markerPreviewHtml(pin), borderWidth: 0, disableAnchor: false, backgroundColor: '#fff' });
        maps.Event.addListener(marker, 'mouseover', () => infoWindow.open(mapRef.current, marker));
        maps.Event.addListener(marker, 'mouseout', () => infoWindow.close());
        maps.Event.addListener(marker, 'click', () => {
          setSelectedPin(pin);
        });
        markersRef.current.push(marker);
        infoWindowsRef.current.push(infoWindow);
        bounds.extend(marker.getPosition());
      });
      if (userLatLng && shouldFocusUserRef.current) {
        focusMapOnUser(userPoint);
        shouldFocusUserRef.current = false;
      } else if (!userLatLng && mapPins.length > 0 && shouldFitInitialBoundsRef.current) {
        mapRef.current.fitBounds(bounds, { top: 44, right: 44, bottom: 44, left: 44 });
        shouldFitInitialBoundsRef.current = false;
      }
      setMapError(null);
    } catch (error) {
      setMapError(error instanceof Error ? error.message : '지도를 준비하지 못했습니다.');
    }
  }, [clientId, focusMapOnUser, mapPins, onCampaignClick, radiusKm, userPoint]);

  useEffect(() => {
    void updateMap();
    return () => {
      markersRef.current.forEach(marker => marker.setMap(null));
      infoWindowsRef.current.forEach(infoWindow => infoWindow.close());
    };
  }, [updateMap]);

  useEffect(() => () => {
    mapEventListenersRef.current.forEach(listener => window.naver?.maps?.Event.removeListener(listener));
    mapEventListenersRef.current = [];
  }, []);

  const requestLocation = () => {
    if (!navigator.geolocation) {
      setLocationState('denied');
      return;
    }
    setLocationState('loading');
    navigator.geolocation.getCurrentPosition(
      position => {
        const point = { lat: position.coords.latitude, lng: position.coords.longitude };
        shouldFocusUserRef.current = true;
        setUserPoint(point);
        setSearchPoint(point);
        setPendingMapPoint(null);
        setLocationState('granted');
        setCurrentPage(1);
        // Apply the viewport immediately as well as through the React update.
        // This covers an unchanged GPS coordinate on a later "갱신" click.
        focusMapOnUser(point);
      },
      () => setLocationState('denied'),
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 5 * 60_000 },
    );
  };

  if (!clientId) {
    return <section className={styles.notice}>지도를 준비 중입니다. 지도 Client ID 설정 후 다시 시도해 주세요.</section>;
  }

  return (
    <section className={styles.shell} aria-label="내 주변 체험단 지도">
      <div className={styles.header}>
        <div>
          <p className={styles.eyebrow}>NEARBY CAMPAIGNS</p>
          <h2>내 주변 체험단</h2>
          <p>{userPoint ? `${isMapAreaSearch ? '이동한 지도 중심' : '현재 위치'} 반경 ${radiusKm}km 안의 공고만 표시합니다.` : '현재 위치를 사용하면 반경 기준의 공고만 표시합니다.'} 지역만 공개된 공고는 지역 중심(추정)으로 표시하며, 상세 주소는 원본 공고에서 확인하세요.</p>
        </div>
        <button type="button" className={styles.locationButton} onClick={requestLocation} disabled={locationState === 'loading'}>
          {locationState === 'loading' ? '위치 확인 중…' : userPoint ? '현재 위치에서 재검색' : '내 위치 사용'}
        </button>
      </div>
      {locationState === 'denied' && <p className={styles.warning}>위치 권한이 허용되지 않아 지역 기준으로 표시합니다. 브라우저 설정에서 권한을 허용할 수 있습니다.</p>}
      {userPoint && (
        <div className={styles.nearbyToolbar} aria-label="내 주변 검색 반경">
          <span>{pendingMapPoint ? '이동한 지도 검색 반경' : '검색 반경'}</span>
          {([10, 30, 50] as const).map(radius => (
            <button key={radius} type="button" className={radiusKm === radius ? styles.radiusActive : ''} onClick={() => { setRadiusKm(radius); setCurrentPage(1); }}>
              {radius}km
            </button>
          ))}
          <strong>{isMapResultLoading || isRegionCenterLoading ? '결과 불러오는 중…' : `${visibleCampaigns.length}건`}</strong>
          {pendingMapPoint && <button type="button" className={styles.searchMapButton} onClick={() => { setSearchPoint(pendingMapPoint); setPendingMapPoint(null); setCurrentPage(1); }}>이 지도에서 재검색</button>}
        </div>
      )}
      {mapError ? <p className={styles.warning}>{mapError}</p> : <div ref={elementRef} className={styles.map} />}
      {selectedPin && (
        <div className={styles.pinDialogBackdrop} role="presentation" onMouseDown={() => setSelectedPin(null)}>
          <section className={styles.pinDialog} role="dialog" aria-modal="true" aria-labelledby="map-pin-dialog-title" onMouseDown={event => event.stopPropagation()}>
            <div className={styles.pinDialogHeader}>
              <div>
                <p>{selectedPin.campaigns.some(campaign => campaign.pointPrecision === 'region') ? '지역 중심 기준' : '지도 위치 기준'}</p>
                <h3 id="map-pin-dialog-title">{selectedPin.campaigns[0]?.location || '근처'} 체험단 {selectedPin.campaigns.length}건</h3>
              </div>
              <button type="button" aria-label="공고 목록 닫기" onClick={() => setSelectedPin(null)}>×</button>
            </div>
            <p className={styles.pinDialogGuide}>공고를 선택하면 상세 정보로 이동합니다.</p>
            <div className={styles.pinCampaignList}>
              {selectedPin.campaigns.map(campaign => (
                <button key={campaign.id} type="button" onClick={() => { setSelectedPin(null); onCampaignClick(campaign); }}>
                  <strong>{campaign.title}</strong>
                  <span>{campaign.location || '지역 확인 필요'} · {campaign.pointPrecision === 'region' ? '지역 중심' : '정확 좌표'}</span>
                </button>
              ))}
            </div>
          </section>
        </div>
      )}
      <div className={styles.list}>
        {paginatedCampaigns.map(campaign => (
          <button key={campaign.id} type="button" className={styles.item} onClick={() => onCampaignClick(campaign)}>
            <span>{campaign.location || '지역 확인 필요'}</span>
            <strong>{campaign.title}</strong>
            <em>{campaign.distanceKm == null ? '지역 기준' : `약 ${campaign.distanceKm < 1 ? Math.round(campaign.distanceKm * 1000) + 'm' : campaign.distanceKm.toFixed(1) + 'km'}`}</em>
          </button>
        ))}
        {!visibleCampaigns.length && <p className={styles.empty}>{userPoint ? `반경 ${radiusKm}km 안에 지역이 확인된 공고가 없습니다. 반경을 넓혀 보세요.` : '현재 조건의 공고에는 지도에 표시할 지역 정보가 없습니다.'}</p>}
      </div>
      {visibleCampaigns.length > NEARBY_PAGE_SIZE && (
        <nav className={styles.pagination} aria-label="내 주변 체험단 페이지">
          <button type="button" onClick={() => setCurrentPage(page => Math.max(1, page - 1))} disabled={currentPage === 1}>이전</button>
          <span><strong>{currentPage}</strong> / {totalPages} 페이지 · {visibleCampaigns.length}건</span>
          <button type="button" onClick={() => setCurrentPage(page => Math.min(totalPages, page + 1))} disabled={currentPage === totalPages}>다음</button>
        </nav>
      )}
    </section>
  );
}
