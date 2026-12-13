const MULTI_PACK_PATTERNS = [
  /(?:^|[\s,(/])(?:[2-9]|\d{2,})\s*(?:개|통|병|팩|봉|포|입)(?:$|[\s,)/])/i,
  /(?:^|[\s,(/])(?:[2-9]|\d{2,})\s*(?:box|pack|ea|pcs)\b/i,
  /(?:^|[\s,(/])(?:[2-9]|\d{2,})\s*개\s*세트/i,
  /(?:세트|set|묶음|번들|패키지|더블팩|트윈팩)/i,
  /\b\d+\s*\+\s*\d+\b/,
  /(?:^|\s)[xX×*]\s*(?:[2-9]|\d{2,})\b/,
  /\b(?:[2-9]|\d{2,})\s*[xX×*](?:\s|$)/,
  /(?:프로틴\s*바|단백질\s*바|쉐이커|셰이커|보틀|샘플|스틱|파우치|캡슐)/i,
  /(?:^|[\s,(/])\d+\s*정(?:$|[\s,)/])/,
];

const WEIGHT_REGEX = /(\d+(?:\.\d+)?)\s*(kg|g|lb|lbs|파운드)(?![a-zA-Z])/gi;
const LB_TO_GRAMS = 453.59237;

export function isMultiPackOrBundle(productName) {
  if (typeof productName !== 'string' || productName.trim() === '') {
    return true;
  }
  return MULTI_PACK_PATTERNS.some((pattern) => pattern.test(productName));
}

export function extractWeightGramsList(productName) {
  if (typeof productName !== 'string') return [];
  const results = [];
  let match;
  WEIGHT_REGEX.lastIndex = 0;

  while ((match = WEIGHT_REGEX.exec(productName)) !== null) {
    const value = Number(match[1]);
    const unit = match[2].toLowerCase();
    if (!Number.isFinite(value) || value <= 0) continue;

    if (unit === 'kg') {
      results.push(value * 1000);
    } else if (unit === 'g') {
      results.push(value);
    } else if (unit === 'lb' || unit === 'lbs' || unit === '파운드') {
      results.push(value * LB_TO_GRAMS);
    }
  }

  return results;
}

export function matchesExpectedWeight(productName, expectedWeightGrams, toleranceRatio = 0.05) {
  const weights = extractWeightGramsList(productName);
  if (weights.length === 0) {
    return false;
  }
  const minAllowed = expectedWeightGrams * (1 - toleranceRatio);
  const maxAllowed = expectedWeightGrams * (1 + toleranceRatio);
  return weights.some((w) => w >= minAllowed && w <= maxAllowed);
}

export function matchesTargetSku(product, target) {
  if (!product || typeof product !== 'object') return false;

  const price = Number(product.productPrice);
  if (!Number.isInteger(price) || price <= 0) return false;

  const name = typeof product.productName === 'string' ? product.productName : '';
  if (!name) return false;

  if (isMultiPackOrBundle(name)) return false;

  if (Array.isArray(target.excludedPatterns)) {
    for (const pattern of target.excludedPatterns) {
      if (pattern.test(name)) return false;
    }
  }

  if (Array.isArray(target.requiredPatterns)) {
    for (const pattern of target.requiredPatterns) {
      if (!pattern.test(name)) return false;
    }
  }

  if (target.expectedWeightGrams != null) {
    const weights = extractWeightGramsList(name);
    if (weights.length > 0) {
      if (!matchesExpectedWeight(name, target.expectedWeightGrams)) {
        return false;
      }
    } else {
      const isVerifiedProductId =
        Array.isArray(target.verifiedProductIds) &&
        target.verifiedProductIds.includes(Number(product.productId));
      if (!isVerifiedProductId) {
        return false;
      }
    }
  }

  return true;
}

export function selectLowestValidCandidate(products, target) {
  if (!Array.isArray(products) || products.length === 0) return null;

  let best = null;
  for (const product of products) {
    if (!matchesTargetSku(product, target)) continue;
    const price = Number(product.productPrice);
    if (!best || price < Number(best.productPrice)) {
      best = product;
    }
  }

  return best;
}
