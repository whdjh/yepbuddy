import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createRateLimiter, CallLimitReachedError } from '../src/rateLimiter.js';
import { CoupangApiError } from '../src/coupangClient.js';
import {
  isMultiPackOrBundle,
  matchesExpectedWeight,
  matchesTargetSku,
  selectLowestValidCandidate,
} from '../src/skuMatcher.js';
import { SUPPLEMENT_TARGETS } from '../src/targets.js';
import { getKstDateString } from '../src/priceStore.js';
import { createFileCursorStore } from '../src/cursorStore.js';
import { runSupplementCrawl } from '../src/crawlSupplements.js';

function createMemoryPriceStore(initialRows = []) {
  const rows = new Map();
  for (const row of initialRows) {
    rows.set(`${row.supplement_id}:${row.observed_date}`, { ...row });
  }

  return {
    rows,
    async getTodayPrice(supplementId, observedDate) {
      return rows.get(`${supplementId}:${observedDate}`) ?? null;
    },
    async saveDailyMinPrice({ supplementId, observedDate, price, observedAt, url, hasExistingRow }) {
      const key = `${supplementId}:${observedDate}`;
      const existing = rows.get(key);
      if (!hasExistingRow && !existing) {
        const next = {
          supplement_id: supplementId,
          observed_date: observedDate,
          price,
          min_price_first_observed_at: observedAt,
          url,
        };
        rows.set(key, next);
        return { action: 'inserted', row: next };
      }
      if (existing && price < existing.price) {
        const next = {
          supplement_id: supplementId,
          observed_date: observedDate,
          price,
          min_price_first_observed_at: observedAt,
          url,
        };
        rows.set(key, next);
        return { action: 'updated', row: next };
      }
      return { action: 'unchanged', row: null };
    },
  };
}

function createMemoryCursorStore(initialCursor = 0) {
  let value = initialCursor;
  const savedHistory = [];
  return {
    savedHistory,
    loadCursor(total) {
      return value >= 0 && value < total ? value : 0;
    },
    saveCursor(next) {
      value = next;
      savedHistory.push(next);
    },
  };
}

test('KST 자정 경계 날짜 계산이 정확하다', () => {
  assert.equal(getKstDateString(new Date('2026-12-13T14:59:59.000Z')), '2026-12-13');
  assert.equal(getKstDateString(new Date('2026-12-13T15:00:00.000Z')), '2026-12-14');
});

test('RateLimiter는 45회까지 허용하고 46번째 호출을 전송 전에 차단하며 최소 1,500ms 간격을 유지한다', async () => {
  let fakeTime = 1_000_000;
  const sleeps = [];
  const limiter = createRateLimiter({
    maxCalls: 45,
    minIntervalMs: 1500,
    now: () => fakeTime,
    sleep: async (ms) => {
      sleeps.push(ms);
      fakeTime += ms;
    },
  });

  for (let i = 1; i <= 45; i += 1) {
    const count = await limiter.acquire();
    assert.equal(count, i);
  }

  assert.equal(sleeps.length, 44);
  assert.ok(sleeps.every((ms) => ms === 1500));

  await assert.rejects(() => limiter.acquire(), CallLimitReachedError);
  assert.equal(limiter.getAttemptCount(), 45);
});

test('SKU 판별: 제품·맛·용량 일치 단품만 인정하고 세트/다중 통/다른 맛/용량 누락을 제외한다', () => {
  const combatTarget = SUPPLEMENT_TARGETS[0]; // ID 1, 초콜릿, 2270g

  assert.equal(isMultiPackOrBundle('머슬팜 컴뱃 웨이 초콜릿 2.27kg, 1개'), false);
  assert.equal(isMultiPackOrBundle('머슬팜 컴뱃 웨이 초콜릿 2.27kg, 2개'), true);
  assert.equal(isMultiPackOrBundle('머슬팜 컴뱃 웨이 초콜릿 2.27kg 1+1 세트'), true);
  assert.equal(isMultiPackOrBundle('머슬팜 컴뱃 프로틴 바 초콜릿 12개입'), true);

  assert.equal(matchesExpectedWeight('머슬팜 컴뱃 웨이 초콜릿 2.27kg', 2270), true);
  assert.equal(matchesExpectedWeight('머슬팜 컴뱃 웨이 초콜릿 5lb', 2270), true);
  assert.equal(matchesExpectedWeight('머슬팜 컴뱃 웨이 초콜릿 907g', 2270), false);
  assert.equal(matchesExpectedWeight('머슬팜 컴뱃 웨이 초콜릿', 2270), false);

  const candidates = [
    { productId: 1, productName: '머슬팜 컴뱃 100% 웨이 프로틴 파우더 초콜릿, 2.27kg, 2개', productPrice: 180000 },
    { productId: 2, productName: '머슬팜 컴뱃 울트라 웨이 바나나 우유 맛, 2.27kg, 1개', productPrice: 80000 },
    { productId: 3, productName: '머슬팜 컴뱃 100% 웨이 프로틴 파우더 초콜릿, 2.27kg, 1개', productPrice: 110000 },
    { productId: 4, productName: '머슬팜 컴뱃 울트라 웨이 초콜릿밀크, 2270g, 1개', productPrice: 95000 },
    { productId: 5, productName: '머슬팜 컴뱃 울트라 웨이 초콜릿밀크', productPrice: 50000 },
  ];

  const selected = selectLowestValidCandidate(candidates, combatTarget);
  assert.equal(selected?.productId, 4);
  assert.equal(matchesTargetSku(candidates[0], combatTarget), false);
  assert.equal(matchesTargetSku(candidates[1], combatTarget), false);
  assert.equal(matchesTargetSku(candidates[4], combatTarget), false);

  // verifiedProductIds는 용량 표기 누락만 허용하며, 다중 통(5개)과 다른 용량(669g)은 여전히 차단
  const goldTarget = SUPPLEMENT_TARGETS.find((t) => t.supplementId === 6);
  const goldCandidates = [
    { productId: 9788750068, productName: '옵티멈뉴트리션 골드 스탠다드 웨이 더블 리치 초콜릿 2.27kg 5개', productPrice: 909500 },
    { productId: 6714215076, productName: 'ON Gold Standard 더블 리치 초콜릿 669g', productPrice: 75400 },
    { productId: 9788750068, productName: '골드 스탠다드 프로틴 파우더 드링크 믹스 더블 리치 초콜릿 2.27 kg', productPrice: 197040 },
    { productId: 9788750068, productName: '옵티멈뉴트리션 골드 스탠다드 웨이 프로틴 보충제 더블 리치 초콜릿', productPrice: 143960 },
  ];
  const selectedGold = selectLowestValidCandidate(goldCandidates, goldTarget);
  assert.equal(selectedGold?.productPrice, 143960);
  assert.equal(matchesTargetSku(goldCandidates[0], goldTarget), false);
  assert.equal(matchesTargetSku(goldCandidates[1], goldTarget), false);
});

test('더 낮은 가격일 때만 가격·최초 관측 시각·URL을 원자적으로 갱신하고, 같거나 높으면 보존하며 Deeplink를 호출하지 않는다', async () => {
  const target = SUPPLEMENT_TARGETS[0];
  const priceStore = createMemoryPriceStore();
  const cursorStore = createMemoryCursorStore(0);
  let deeplinkCalls = 0;

  let mockPrice = 100000;
  let mockProductId = 101;
  const coupangClient = {
    async searchProducts() {
      return [
        {
          productId: mockProductId,
          productName: '머슬팜 컴뱃 울트라 웨이 초콜릿밀크, 2.27kg, 1개',
          productPrice: mockPrice,
          productUrl: `https://link.coupang.com/re/AFFSDP?pageKey=${mockProductId}`,
        },
      ];
    },
    async convertToDeeplink(url) {
      deeplinkCalls += 1;
      return `https://link.coupang.com/a/short-${mockProductId}`;
    },
  };

  // 1회차: 오늘 행 없음 -> 삽입 + Deeplink 1회
  const t1 = new Date('2026-12-14T01:00:00.000Z');
  await runSupplementCrawl({
    targets: [target],
    coupangClient,
    priceStore,
    cursorStore,
    now: () => t1,
    logger: { log() {}, warn() {}, error() {} },
  });

  const row1 = await priceStore.getTodayPrice(1, '2026-12-14');
  assert.equal(row1.price, 100000);
  assert.equal(row1.min_price_first_observed_at, t1.toISOString());
  assert.equal(row1.url, 'https://link.coupang.com/a/short-101');
  assert.equal(deeplinkCalls, 1);

  // 2회차: 동일 가격 -> 유지 + Deeplink 미호출
  const t2 = new Date('2026-12-14T02:00:00.000Z');
  mockProductId = 102;
  await runSupplementCrawl({
    targets: [target],
    coupangClient,
    priceStore,
    cursorStore,
    now: () => t2,
    logger: { log() {}, warn() {}, error() {} },
  });
  const row2 = await priceStore.getTodayPrice(1, '2026-12-14');
  assert.equal(row2.price, 100000);
  assert.equal(row2.min_price_first_observed_at, t1.toISOString());
  assert.equal(row2.url, 'https://link.coupang.com/a/short-101');
  assert.equal(deeplinkCalls, 1);

  // 3회차: 더 높은 가격 -> 유지 + Deeplink 미호출
  const t3 = new Date('2026-12-14T03:00:00.000Z');
  mockPrice = 105000;
  await runSupplementCrawl({
    targets: [target],
    coupangClient,
    priceStore,
    cursorStore,
    now: () => t3,
    logger: { log() {}, warn() {}, error() {} },
  });
  assert.equal(deeplinkCalls, 1);

  // 4회차: 더 낮은 가격 -> 가격·최초 관측 시각·URL 모두 원자적 갱신 + Deeplink 1회
  const t4 = new Date('2026-12-14T04:00:00.000Z');
  mockPrice = 92000;
  mockProductId = 104;
  await runSupplementCrawl({
    targets: [target],
    coupangClient,
    priceStore,
    cursorStore,
    now: () => t4,
    logger: { log() {}, warn() {}, error() {} },
  });
  const row4 = await priceStore.getTodayPrice(1, '2026-12-14');
  assert.equal(row4.price, 92000);
  assert.equal(row4.min_price_first_observed_at, t4.toISOString());
  assert.equal(row4.url, 'https://link.coupang.com/a/short-104');
  assert.equal(deeplinkCalls, 2);
});

test('실패 또는 한도 도달 시 현재 제품 cursor를 저장하고 종료하며, 다음 실행에서 해당 제품부터 원형 순회한다', async () => {
  const targets = SUPPLEMENT_TARGETS.slice(0, 4); // index 0, 1, 2, 3
  const priceStore = createMemoryPriceStore();
  const cursorStore = createMemoryCursorStore(0);
  const visitedFirstRun = [];
  const visitedSecondRun = [];

  let failOnIndex2 = true;
  const coupangClient = {
    async searchProducts(keyword) {
      const idx = targets.findIndex((t) =>
        Array.isArray(t.keywords) ? t.keywords.includes(keyword) : t.keyword === keyword,
      );
      if (failOnIndex2) {
        if (visitedFirstRun[visitedFirstRun.length - 1] !== idx) visitedFirstRun.push(idx);
        if (idx === 2) {
          throw new CoupangApiError('429', { status: 429, code: 'API_RATE_LIMIT_429' });
        }
      } else {
        if (visitedSecondRun[visitedSecondRun.length - 1] !== idx) visitedSecondRun.push(idx);
      }
      return [];
    },
    async convertToDeeplink() {
      return 'https://link.coupang.com/a/x';
    },
  };

  // 1차 실행: index 0, 1 처리 후 index 2에서 429 중단 -> cursor = 2 저장
  const run1 = await runSupplementCrawl({
    targets,
    coupangClient,
    priceStore,
    cursorStore,
    logger: { log() {}, warn() {}, error() {} },
  });
  assert.equal(run1.completed, false);
  assert.equal(run1.stoppedAtIndex, 2);
  assert.equal(run1.nextCursor, 2);
  assert.deepEqual(visitedFirstRun, [0, 1, 2]);

  // 2차 실행: cursor 2부터 원형 순회 -> [2, 3, 0, 1]
  failOnIndex2 = false;
  const run2 = await runSupplementCrawl({
    targets,
    coupangClient,
    priceStore,
    cursorStore,
    logger: { log() {}, warn() {}, error() {} },
  });
  assert.equal(run2.completed, true);
  assert.deepEqual(visitedSecondRun, [2, 3, 0, 1]);
});

test('파일 커서 스토어가 커서를 저장하고 복원하며, 범위 밖/손상 시 0으로 폴백한다', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yb-cursor-'));
  const filePath = path.join(tmpDir, 'cursor.json');
  const store = createFileCursorStore(filePath);

  assert.equal(store.loadCursor(8), 0);
  store.saveCursor(5);
  assert.equal(store.loadCursor(8), 5);
  assert.equal(store.loadCursor(4), 0);

  fs.writeFileSync(filePath, '{invalid-json', 'utf8');
  assert.equal(store.loadCursor(8), 0);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
