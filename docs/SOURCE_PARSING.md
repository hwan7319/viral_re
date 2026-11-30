# Source Parsing Contract

Each source uses an isolated list adapter. A list adapter must preserve only values published by the source; it must leave unavailable fields empty or zero rather than estimate them.

| Source | List route | Detail enrichment | Deadline source | Counts source |
| --- | --- | --- | --- | --- |
| 강남맛집 | AJAX list | optional modal refresh | list D-day | list/detail when published |
| 디너의여왕 | campaign list | benefit and mission | list `N일 남음` application countdown | list when published |
| 포블로그 | session-backed API | detail refresh | list remaining days | list/detail |
| 리뷰노트 | official API | official API | API end time | API applicant and quota |
| 클라우드리뷰 | homepage | all current detail pages | detail `모집 기간` | detail `신청자 N/M` |
| 레뷰 | Weble API | API/detail | API date | API/detail |
| 미블 | public list | detail refresh | list D-day | unavailable unless published |
| 링블 | 4 categories × 5 pages | cached, 12-way detail requests | detail `모집 기간` | detail when published |
| 놀러와체험단 | public list | all current detail pages | detail `리뷰어 신청` period, then countdown timestamp | detail when published |
| 모블 | public list | detail refresh | list `오늘마감` / `내일마감` / `N일 남음` | list when published |
| 아싸뷰 | current pages | detail refresh | not publicly listed | detail when published |
| 오마이블로그 | official API | official API | API end date | API when published |
| 리뷰플레이스 | public list | all current detail pages | detail `모집기간` | detail `#cmp_curr_num` 신청자/정원 |
| 인그램 | public campaign list | all current `모집 중` detail pages | detail `신청 YYYY.MM.DD ~ YYYY.MM.DD`; `상시 모집`은 미공개로 유지 | detail `신청 현황 N / M명` |
| 블로그랩 | public home list | listed campaign details | detail `리뷰어 신청기간 M.DD ~ M.DD`; `상시모집`은 미공개로 유지 | detail fixed panel `신청 N / 모집 M` |
| 후키 | 공식 방문·배송·기자단·구매평 목록 | listed campaign details | detail `모집기간 M.DD ~ M.DD` | detail `신청한 리뷰어 N/M` |
| 파블로 | public 배송·방문·기자단 최신 목록 | listed campaign details | detail public calendar application end date | detail `신청자/모집 N명 선정` |
| 리뷰어스 | public active campaign list | all listed campaign details | detail `리뷰어 신청기간 M.DD ~ M.DD` | detail `신청 N / 모집 M` |
| 체험인 | 공식 공개 API의 방문·배송·기자단·구매평 활성 목록 | 목록의 모든 항목을 공식 상세 API로 상태 재검증 | detail `recruitmentEndDate`를 한국 시간 날짜로 변환 | detail `appliedCount` / `participantCount` |

`npm run test:live` validates every list adapter for direct URLs, IDs, titles, platforms, and published deadlines. Before changing a parser, run the source-specific live check and add a regression fixture for any new detail pattern. The scheduled full sync runs every ten minutes and uses the same adapters as on-demand search.

## Data provenance

Every stored campaign records the strongest source used for its current values: `list`, `api`, or `detail`. The detail panel exposes this as 목록 수집, 공식 API 수집, or 상세 원본 검증, with the last update time. A later list refresh must not downgrade a campaign already verified from an API or detail page.

## Scheduled source health

Each full synchronization writes one health record per source to `crawling_logs`: `SUCCESS`, `EMPTY`, or `FAILED`, together with item count, duration in the server log, and any error message. Filter-only on-demand refreshes also write their selected source results so their freshness can suppress redundant collection; keyword on-demand searches do not alter this health record. Read the latest result for every source from `GET /api/source-health`.

Before a health record is written, a structural quality gate checks that every result has a unique ID, title, and absolute detail URL. It also compares the result against the previous successful collection: a source with at least ten prior results raises a `QUALITY_WARNING` when its count falls by more than 50%. The warning is recorded without deleting the last verified campaigns. Optional values such as a rolling-recruitment deadline are deliberately not treated as failures.

Do not turn missing values into future deadlines, fixed quotas, or estimated applicant counts. Remove old rows from a source when its current detail-backed list is authoritative and the old rows have no verifiable deadline.
