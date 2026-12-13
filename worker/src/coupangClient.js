import axios from 'axios';
import { generateHmac } from '../utils/hmacGenerator.js';

const COUPANG_API_DOMAIN = 'https://api-gateway.coupang.com';

export class CoupangApiError extends Error {
  constructor(message, { status = null, code = 'COUPANG_API_ERROR', cause = null } = {}) {
    super(message);
    this.name = 'CoupangApiError';
    this.status = status;
    this.code = code;
    this.cause = cause;
  }
}

export function createCoupangClient({
  accessKey,
  secretKey,
  rateLimiter,
  httpClient = axios,
  timeoutMs = 10000,
}) {
  if (!accessKey || !secretKey) {
    throw new Error('COUPANG_ACCESS_KEY 및 COUPANG_SECRET_KEY가 필요합니다.');
  }

  async function request({ method, path, data }) {
    await rateLimiter.acquire();

    const authorization = generateHmac(method, path, secretKey, accessKey);

    try {
      const response = await httpClient.request({
        method,
        url: `${COUPANG_API_DOMAIN}${path}`,
        headers: {
          Authorization: authorization,
          'Content-Type': 'application/json',
        },
        data,
        timeout: timeoutMs,
      });

      if (response.status === 429) {
        throw new CoupangApiError('쿠팡 API 호출 제한 초과 (429)', {
          status: 429,
          code: 'API_RATE_LIMIT_429',
        });
      }

      return response.data;
    } catch (err) {
      if (err instanceof CoupangApiError) {
        throw err;
      }
      const status = err.response?.status ?? null;
      if (status === 429) {
        throw new CoupangApiError('쿠팡 API 호출 제한 초과 (429)', {
          status: 429,
          code: 'API_RATE_LIMIT_429',
          cause: err,
        });
      }
      const detail = err.response?.data?.message || err.message || 'Unknown error';
      throw new CoupangApiError(`쿠팡 API 호출 실패: ${detail}`, {
        status,
        code: 'COUPANG_API_ERROR',
        cause: err,
      });
    }
  }

  async function searchProducts(keyword, limit = 10) {
    const path = `/v2/providers/affiliate_open_api/apis/openapi/v1/products/search?keyword=${encodeURIComponent(keyword)}&limit=${limit}`;
    const body = await request({ method: 'GET', path });

    if (body?.rCode !== '0') {
      throw new CoupangApiError(`쿠팡 검색 API 비정상 응답 (rCode=${body?.rCode})`, {
        code: 'COUPANG_BAD_RESPONSE',
      });
    }

    return Array.isArray(body?.data?.productData) ? body.data.productData : [];
  }

  async function convertToDeeplink(productUrl, subId) {
    const path = '/v2/providers/affiliate_open_api/apis/openapi/v1/deeplink';
    const body = await request({
      method: 'POST',
      path,
      data: {
        coupangUrls: [productUrl],
        ...(subId ? { subId } : {}),
      },
    });

    if (body?.rCode !== '0' || !Array.isArray(body?.data) || body.data.length === 0) {
      throw new CoupangApiError(`쿠팡 Deeplink API 비정상 응답 (rCode=${body?.rCode})`, {
        code: 'DEEPLINK_FAILED',
      });
    }

    const first = body.data[0];
    const url = first?.shortenUrl || first?.landingUrl || null;
    if (!url) {
      throw new CoupangApiError('쿠팡 Deeplink 응답에 유효한 URL이 없습니다.', {
        code: 'DEEPLINK_FAILED',
      });
    }

    return url;
  }

  return {
    searchProducts,
    convertToDeeplink,
  };
}
