# 모바일 앱 내부 테스트 체크리스트

## 사전 조건

- Apple Developer Program 및 Google Play Console 계정의 소유권을 확인한다.
- EAS 계정으로 `apps/mobile`에서 로그인한다. 계정 비밀번호·인증 코드는 저장소나 환경 파일에 저장하지 않는다.
- `app.json`의 iOS Bundle ID와 Android package `kr.co.viralre.app`은 등록 전에 실제 소유 가능한 식별자로 확정한다.

## 로컬 품질 게이트

```bash
cd apps/mobile
npm run typecheck
npm run lint
npx expo export --platform web
```

모두 통과한 커밋만 내부 빌드 대상으로 삼는다.

## 내부 빌드

```bash
cd apps/mobile
npx eas-cli@latest login
npx eas-cli@latest build --profile preview --platform android
npx eas-cli@latest build --profile preview --platform ios
```

빌드 링크를 Android 내부 테스터와 TestFlight 테스터에게만 배포한다. 운영 API는 HTTPS `https://viral-re.co.kr`을 사용한다.

## 기기 검증

1. 검색어 입력, 빈 검색어, 네트워크 끊김 후 재시도를 확인한다.
2. 카테고리·플랫폼·모집 유형·지역·출처 사이트에서 복수 선택을 확인한다. 같은 그룹은 OR, 그룹 사이는 AND여야 한다.
3. 조건을 고른 뒤 `조건 적용` 전에는 목록이 바뀌지 않는지, 정렬은 즉시 반영되는지 확인한다.
4. 공고 상세의 모집 정원·마감일·미션과 원본 공고 열기를 확인한다.
5. 설정의 개인정보처리방침, 서비스 원칙, 고객문의 링크를 확인한다.
6. 작은 화면, 큰 글자, 회전 방지, 백그라운드 복귀를 각각 확인한다.

크래시, 원본 링크 실패, 조건과 다른 결과, 정책 링크 실패는 공개 심사 전 차단 이슈로 기록한다.
