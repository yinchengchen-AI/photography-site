/**
 * 口令哈希
 * ---------------------------------------------------------------------------
 * 用 Node 内置 crypto 的 scrypt，不引 bcrypt/argon2：
 *   · 免原生编译，部署到 1 核 2G 的 ECS 上不会卡在 node-gyp
 *   · scrypt 是内存硬函数，抗 GPU 暴力破解，强度足够
 *
 * 存储格式：scrypt$N$r$p$saltB64$hashB64
 * 把参数写进哈希串里，将来调强度时旧口令仍能校验通过 —— 不需要强制改密。
 */
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);

const N = 16384; // CPU/内存开销
const R = 8; // 块大小
const P = 1; // 并行度
const KEYLEN = 64;
const SALT_BYTES = 16;

/** 生成口令哈希 */
export async function hashPassword(plain) {
  if (typeof plain !== 'string' || plain.length < 8) {
    throw new Error('口令至少 8 位');
  }
  const salt = crypto.randomBytes(SALT_BYTES);
  const derived = await scrypt(plain, salt, KEYLEN, { N, r: R, p: P });
  return ['scrypt', N, R, P, salt.toString('base64'), derived.toString('base64')].join('$');
}

/**
 * 校验口令。
 * 用 timingSafeEqual 逐字节比较 —— 普通的 === 会在第一个不同字节处返回，
 * 攻击者能靠响应时间差逐位猜出哈希。
 */
export async function verifyPassword(plain, stored) {
  if (typeof plain !== 'string' || typeof stored !== 'string') return false;

  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;

  const [, nStr, rStr, pStr, saltB64, hashB64] = parts;
  const salt = Buffer.from(saltB64, 'base64');
  const expected = Buffer.from(hashB64, 'base64');

  let derived;
  try {
    derived = await scrypt(plain, salt, expected.length, {
      N: Number(nStr),
      r: Number(rStr),
      p: Number(pStr),
    });
  } catch {
    return false;
  }

  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/** 生成随机 token（会话用），返回 { token, tokenHash } */
export function newToken(bytes = 32) {
  const token = crypto.randomBytes(bytes).toString('base64url');
  return { token, tokenHash: sha256(token) };
}

export function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}
