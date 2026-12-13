import path from 'node:path';
import { pathToFileURL } from 'node:url';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

import { SUPPLEMENT_TARGETS } from './targets.js';
import { createRateLimiter, CallLimitReachedError } from './rateLimiter.js';
import { createCoupangClient, CoupangApiError } from './coupangClient.js';
import { selectLowestValidCandidate } from './skuMatcher.js';
import { createSupabasePriceStore, getKstDateString } from './priceStore.js';
import { createFileCursorStore, DEFAULT_CURSOR_FILE_PATH } from './cursorStore.js';

function isValidPartnerUrl(url) {
  if (typeof url !== 'string' || !url.startsWith('https://')) return false;
  try {
    const parsed = new URL(url);
    return parsed.hostname === 'link.coupang.com' || parsed.hostname.endsWith('.coupang.com');
  } catch {
    return false;
  }
}

function buildDeeplinkInputUrl(candidate) {
  if (candidate?.productId) {
    return `https://www.coupang.com/vp/products/${candidate.productId}`;
  }
  return candidate?.productUrl ?? null;
}

export async function runSupplementCrawl({
  targets = SUPPLEMENT_TARGETS,
  coupangClient,
  priceStore,
  cursorStore,
  now = () => new Date(),
  dryRun = false,
  logger = console,
}) {
  if (!Array.isArray(targets) || targets.length === 0) {
    return {
      completed: true,
      stoppedAtIndex: null,
      nextCursor: 0,
      results: [],
    };
  }

  const startCursor = cursorStore.loadCursor(targets.length);
  const results = [];
  logger.log(`🚀 보충제 가격 수집 시작 (cursor=${startCursor}, targets=${targets.length}, dryRun=${dryRun})`);

  for (let step = 0; step < targets.length; step += 1) {
    const index = (startCursor + step) % targets.length;
    const target = targets[index];

    try {
      const keywordsToTry = Array.isArray(target.keywords) && target.keywords.length > 0
        ? target.keywords
        : [target.keyword];

      let candidate = null;
      let totalSearched = 0;

      for (const keyword of keywordsToTry) {
        const products = await coupangClient.searchProducts(keyword, 10);
        totalSearched += products.length;
        candidate = selectLowestValidCandidate(products, target);
        if (candidate) break;
      }

      if (!candidate) {
        logger.log(
          `  ⏭️ [ID ${target.supplementId}] ${target.name}: 일치하는 단일 SKU 후보 없음 (키워드 ${keywordsToTry.length}개, 검색 ${totalSearched}건)`,
        );
        results.push({ supplementId: target.supplementId, status: 'no_candidate' });
        continue;
      }

      const candidatePrice = Number(candidate.productPrice);
      const currentNow = now();
      const observedDate = getKstDateString(currentNow);
      const existing = await priceStore.getTodayPrice(target.supplementId, observedDate);

      if (existing && candidatePrice >= existing.price) {
        logger.log(
          `  ➖ [ID ${target.supplementId}] ${target.name}: 기존 최저가 유지 (${existing.price}원 <= 후보 ${candidatePrice}원)`,
        );
        results.push({
          supplementId: target.supplementId,
          status: 'kept',
          price: existing.price,
          candidatePrice,
        });
        continue;
      }

      let partnerUrl = null;
      const deeplinkInput = buildDeeplinkInputUrl(candidate);
      if (deeplinkInput) {
        try {
          partnerUrl = await coupangClient.convertToDeeplink(deeplinkInput);
        } catch (err) {
          if (err instanceof CallLimitReachedError || err?.code === 'API_RATE_LIMIT_429') {
            throw err;
          }
          if (isValidPartnerUrl(candidate.productUrl)) {
            logger.warn(`  ⚠️ [ID ${target.supplementId}] Deeplink 실패, 검색 응답 파트너스 URL로 대체: ${err.message}`);
            partnerUrl = candidate.productUrl;
          } else {
            logger.warn(`  ⚠️ [ID ${target.supplementId}] Deeplink 실패 및 대체 URL 없음, 갱신 건너뜀: ${err.message}`);
            results.push({ supplementId: target.supplementId, status: 'deeplink_failed' });
            continue;
          }
        }
      }

      if (!partnerUrl) {
        logger.warn(`  ⚠️ [ID ${target.supplementId}] 유효한 파트너스 URL 없음, 갱신 건너뜀`);
        results.push({ supplementId: target.supplementId, status: 'no_url' });
        continue;
      }

      if (dryRun) {
        logger.log(
          `  🧪 [DRY-RUN][ID ${target.supplementId}] ${target.name}: ${observedDate} ${candidatePrice}원 (${candidate.productName})`,
        );
        results.push({
          supplementId: target.supplementId,
          status: 'dry_run',
          price: candidatePrice,
          url: partnerUrl,
        });
        continue;
      }

      const observedAt = currentNow.toISOString();
      const saveResult = await priceStore.saveDailyMinPrice({
        supplementId: target.supplementId,
        observedDate,
        price: candidatePrice,
        observedAt,
        url: partnerUrl,
        hasExistingRow: Boolean(existing),
      });

      logger.log(
        `  ✅ [ID ${target.supplementId}] ${target.name}: ${saveResult.action} (${observedDate}, ${candidatePrice}원)`,
      );
      results.push({
        supplementId: target.supplementId,
        status: saveResult.action,
        price: candidatePrice,
        observedDate,
        observedAt,
        url: partnerUrl,
      });
    } catch (err) {
      if (err instanceof CallLimitReachedError || err instanceof CoupangApiError) {
        logger.error(
          `🛑 [ID ${target.supplementId}] ${target.name} 처리 중 중단 (${err.code ?? err.name}): ${err.message}`,
        );
        cursorStore.saveCursor(index);
        logger.log(`💾 다음 실행 재개용 cursor 저장: ${index}`);
        return {
          completed: false,
          stoppedAtIndex: index,
          nextCursor: index,
          stopReason: err.code ?? err.name,
          results,
        };
      }

      logger.error(`❌ [ID ${target.supplementId}] ${target.name} DB/내부 오류: ${err.message}`);
      cursorStore.saveCursor(index);
      logger.log(`💾 오류 발생 지점 cursor 저장: ${index}`);
      throw err;
    }
  }

  const nextCursor = (startCursor + targets.length) % targets.length;
  cursorStore.saveCursor(nextCursor);
  logger.log(`🏁 전체 순회 완료 (다음 cursor=${nextCursor})`);

  return {
    completed: true,
    stoppedAtIndex: null,
    nextCursor,
    results,
  };
}

async function main() {
  dotenv.config();
  dotenv.config({ path: path.resolve(process.cwd(), '../.env.local') });

  const accessKey = process.env.COUPANG_ACCESS_KEY;
  const secretKey = process.env.COUPANG_SECRET_KEY;
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!accessKey || !secretKey) {
    console.error('❌ 필수 환경 변수 누락: COUPANG_ACCESS_KEY 또는 COUPANG_SECRET_KEY');
    process.exit(1);
  }
  if (!supabaseUrl || !supabaseServiceRoleKey) {
    console.error('❌ 필수 환경 변수 누락: SUPABASE_URL 또는 SUPABASE_SERVICE_ROLE_KEY');
    process.exit(1);
  }

  const dryRun = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true';
  const singleTargetId = process.env.SINGLE_TARGET_ID ? Number(process.env.SINGLE_TARGET_ID) : null;
  const targets = singleTargetId
    ? SUPPLEMENT_TARGETS.filter((t) => t.supplementId === singleTargetId)
    : SUPPLEMENT_TARGETS;

  if (targets.length === 0) {
    console.error(`❌ 유효하지 않은 SINGLE_TARGET_ID: ${singleTargetId}`);
    process.exit(1);
  }

  const rateLimiter = createRateLimiter();
  const coupangClient = createCoupangClient({ accessKey, secretKey, rateLimiter });
  const supabase = createClient(supabaseUrl, supabaseServiceRoleKey);
  const priceStore = createSupabasePriceStore(supabase);
  const cursorStore = createFileCursorStore(process.env.CURSOR_FILE_PATH || DEFAULT_CURSOR_FILE_PATH);

  const summary = await runSupplementCrawl({
    targets,
    coupangClient,
    priceStore,
    cursorStore,
    dryRun,
  });

  console.log(
    `📊 실행 요약: API 시도 ${rateLimiter.getAttemptCount()}/${rateLimiter.maxCalls}회, 완료=${summary.completed}, nextCursor=${summary.nextCursor}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('❌ 보충제 가격 수집기 실패:', err.message);
    process.exit(1);
  });
}
