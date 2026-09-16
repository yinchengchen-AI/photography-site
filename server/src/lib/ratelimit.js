/**
 * 极简滑动窗口限流
 * ---------------------------------------------------------------------------
 * 用于登录接口的 IP 级限流。放在内存里就够了：
 *   · 单进程部署，重启丢计数可以接受
 *   · 真正的账号锁定（failed_count / locked_until）是持久化在数据库里的，
 *     即使限流被绕过，账号级防护依然生效
 *
 * 如果将来做了多进程 / 多机，这里要换成 Redis 或数据库计数。
 */
const buckets = new Map();

/** 定期清理过期的桶，防止内存无限增长 */
const SWEEP_MS = 10 * 60 * 1000;
const sweeper = setInterval(() => {
  const now = Date.now();
  for (const [key, hits] of buckets) {
    const alive = hits.filter((t) => now - t < SWEEP_MS);
    if (alive.length === 0) buckets.delete(key);
    else buckets.set(key, alive);
  }
}, SWEEP_MS);
sweeper.unref?.(); // 不阻止进程退出

/**
 * @param {string} key    限流维度，如 `login:1.2.3.4`
 * @param {number} limit  窗口内允许的次数
 * @param {number} windowMs 窗口长度
 * @returns {{ ok: boolean, remaining: number, retryAfter: number }}
 */
export function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  const hits = (buckets.get(key) || []).filter((t) => now - t < windowMs);

  if (hits.length >= limit) {
    const retryAfter = Math.ceil((windowMs - (now - hits[0])) / 1000);
    buckets.set(key, hits);
    return { ok: false, remaining: 0, retryAfter };
  }

  hits.push(now);
  buckets.set(key, hits);
  return { ok: true, remaining: limit - hits.length, retryAfter: 0 };
}

/** 成功之后清掉计数（例如登录成功），避免正常用户被自己之前的失败拖累 */
export function rateLimitReset(key) {
  buckets.delete(key);
}
