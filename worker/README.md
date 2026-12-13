# YepBuddy Worker

쿠팡 파트너스 상품 가격을 주기적으로 확인해 Supabase에 일별 이력으로 저장하고, 모바일 앱의 가격대 판정과 가격 추이 그래프로 연결하는 워커입니다.

현재 새 보충제 가격 수집기([src/crawlSupplements.js](./src/crawlSupplements.js), [crawl-supplements.yml](../.github/workflows/crawl-supplements.yml))가 `yb_supplement_prices_daily` 테이블에 KST 일일 최저가를 수집하도록 구현되어 있습니다. 기존 `protein_prices_daily` 기반 레거시 트래커([trackers/](./trackers/))는 중복 호출 방지를 위해 예약 실행을 비활성화했습니다.

## 전체 아키텍처

![YepBuddy Worker 전체 아키텍처](./docs/assets/worker-architecture.png)

---

## 핵심 구현

### 가격 이력을 구매 판단 정보로 전환한 프로틴 가격 추적

> 상품별 가격을 일별 이력으로 축적하고 현재가를 해당 상품의 과거 가격과 비교해 상대적인 가격 수준을 제공합니다.

#### 문제

현재 가격만으로는 평소보다 저렴한지 판단하기 어렵고, 상품마다 가격대가 달라 하나의 고정 금액을 공통 기준으로 사용할 수도 없었습니다.

#### 핵심 선택

GitHub Actions로 가격 조회를 30분 간격으로 예약하고, 검색 결과에서는 미리 지정한 상품과 일치하는 값만 선택했습니다. 현재 가격은 자주 갱신하되 가격 이력은 일 단위로 유지하기 위해 같은 날짜의 데이터는 새로운 행을 추가하지 않고 최신 값으로 갱신했습니다.

```js
await supabase
  .from("protein_prices_daily")
  .upsert([insertData], {
    onConflict: "protein_id,observed_date",
    ignoreDuplicates: false,
  })
```

워커는 가격을 수집하고 저장하는 역할만 담당합니다. 모바일 앱은 조회한 가격 통계로 현재 가격대를 판정합니다. 표본이 충분하면 과거 가격의 하위 20%와 상위 20% 경계값을 사용하고, 표본이 부족하면 중앙 가격 대비 10% 범위를 임시 기준으로 사용합니다.

```ts
if (
  p20 != null &&
  p50 != null &&
  p80 != null &&
  Number.isFinite(p20) &&
  Number.isFinite(p50) &&
  Number.isFinite(p80) &&
  sampleCount >= 5
) {
  if (price <= p20) return { kind: "low", color: "green", reason: "P20 이하" }
  if (price >= p80) return { kind: "high", color: "red", reason: "P80 이상" }
  return { kind: "mid", color: "blue", reason: "중간 구간" }
}

if (p50 != null && Number.isFinite(p50) && p50 > 0) {
  if (price <= p50 * 0.9) {
    return { kind: "low", color: "green", reason: "중앙값-10% 이하" }
  }
  if (price >= p50 * 1.1) {
    return { kind: "high", color: "red", reason: "중앙값+10% 이상" }
  }
  return { kind: "mid", color: "blue", reason: "중앙값±10%" }
}
```

목록에서는 저점, 중간, 고점 배지로 현재 가격 수준을 빠르게 비교하고, 상세 화면에서는 조회된 가격 이력의 최고가와 최저가 및 추이 그래프로 가격 변화의 맥락을 제공합니다.

#### 결과

- 30분 간격으로 현재 가격을 확인하고 상품별 일별 가격 이력 축적
- 같은 날짜의 중복 행 없이 현재 가격을 최신 값으로 갱신
- 상품별 과거 가격을 기준으로 상대적인 가격대 제공
- 목록 배지와 상세 가격 추이 그래프로 구매 판단 지원

#### 현재 한계

- 가격대 기준은 사용자 행동으로 검증된 절대 기준이 아닌 초기 제품 가설
- 같은 날의 중간 가격은 덮어쓰므로 일중 가격 변화는 보존하지 않음
- 차트는 관측 순서를 사용하므로 누락된 날짜 사이의 실제 시간 간격을 표현하지 않음

## 보충제 수집기 (`yb_supplement_prices_daily`)

2026-12-14부터 새 보충제 가격 수집기([src/crawlSupplements.js](./src/crawlSupplements.js))와 GitHub Actions 워크플로([crawl-supplements.yml](../.github/workflows/crawl-supplements.yml))를 사용한다.

### 실행 및 테스트

```bash
cd worker
npm test                                    # 단위 테스트 (6개 시나리오)
DRY_RUN=1 node src/crawlSupplements.js      # DB 저장 없이 전체 순회 점검
SINGLE_TARGET_ID=1 DRY_RUN=1 node src/crawlSupplements.js  # 단일 제품 점검
```

### 구현된 수집 규칙

- **대상 관리**: [src/targets.js](./src/targets.js)에서 프로틴 4종(ID 1·2·4·6)을 고정 배열로 관리한다. ID 10·11(마이프로틴)은 수집에서 제외한다.
- **SKU 매칭 ([src/skuMatcher.js](./src/skuMatcher.js))**: 제품·맛·용량이 모두 일치하는 단일 통 SKU만 인정한다. 여러 통·세트·바·쉐이커 등은 제외하며 묶음 가격 환산과 추정 할인율을 적용하지 않는다.
- **일일 최저가 저장 ([src/priceStore.js](./src/priceStore.js))**: 날짜는 `Asia/Seoul`(KST), 유일 키는 `(supplement_id, observed_date)`다. 오늘 행이 없으면 삽입하고, 기존 가격보다 더 낮을 때만 가격·최초 관측 시각·URL을 조건부 UPDATE(`price > newPrice`)로 원자적 갱신한다. 같거나 높은 가격은 모든 값을 유지한다.
- **Deeplink 최적화**: Search 결과의 유효 후보 최저가가 새 행이거나 오늘 DB 가격보다 낮을 때만 Deeplink API를 호출한다. 일반 Deeplink 실패 시 Search 응답에 유효한 쿠팡 파트너스 URL이 있으면 대체하고, 없으면 해당 갱신을 건너뛴다.
- **호출 제한 ([src/rateLimiter.js](./src/rateLimiter.js))**: 실행당 최대 **45회** 요청 시도, 호출 간격 최소 **1,500ms**를 적용한다. Search·Deeplink·실패 요청 모두 시도 전에 카운트하며 46번째 요청은 전송 전에 차단한다.
- **커서 및 원형 순회 ([src/cursorStore.js](./src/cursorStore.js))**: API 실패(429/오류) 또는 호출 한도 도달 시 즉시 재시도하지 않고 미처리 현재 제품의 0-based index를 `.cache/supplement-cursor.json`에 저장한 뒤 종료한다. GitHub Actions에서는 `actions/cache/restore` + `actions/cache/save` (`if: always()`)로 실행 간 커서를 영구 보관하며, 다음 실행에서 해당 제품부터 원형 순회한다.
- **예약 실행 ([crawl-supplements.yml](../.github/workflows/crawl-supplements.yml))**: 5분 간격(`*/5 * * * *`), concurrency 그룹 `supplement-price-crawler` (`cancel-in-progress: false`). 기존 [crawl-coupang.yml](../.github/workflows/crawl-coupang.yml)의 30분 예약은 중복 호출 방지를 위해 비활성화했다.
