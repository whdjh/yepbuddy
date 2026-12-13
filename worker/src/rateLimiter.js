export const DEFAULT_MAX_CALLS_PER_RUN = 45;
export const DEFAULT_MIN_CALL_INTERVAL_MS = 1500;

export class CallLimitReachedError extends Error {
  constructor(maxCalls) {
    super(`API 호출 한도 도달 (${maxCalls}회): 추가 요청을 차단했습니다.`);
    this.name = 'CallLimitReachedError';
    this.code = 'CALL_LIMIT_REACHED';
  }
}

export function createRateLimiter({
  maxCalls = DEFAULT_MAX_CALLS_PER_RUN,
  minIntervalMs = DEFAULT_MIN_CALL_INTERVAL_MS,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  let attempts = 0;
  let lastAttemptAt = null;
  let queue = Promise.resolve();

  function acquire() {
    const task = queue.then(async () => {
      if (attempts >= maxCalls) {
        throw new CallLimitReachedError(maxCalls);
      }

      if (lastAttemptAt !== null) {
        const elapsed = now() - lastAttemptAt;
        const waitMs = minIntervalMs - elapsed;
        if (waitMs > 0) {
          await sleep(waitMs);
        }
      }

      attempts += 1;
      lastAttemptAt = now();
      return attempts;
    });

    queue = task.catch(() => {});
    return task;
  }

  return {
    acquire,
    getAttemptCount: () => attempts,
    maxCalls,
    minIntervalMs,
  };
}
