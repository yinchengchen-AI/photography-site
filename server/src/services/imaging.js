/**
 * 图片处理服务
 * ---------------------------------------------------------------------------
 * 这是整个后台最有价值的一块：管理员只丢一张原图进来，
 * 服务端自动完成「三档尺寸 + LQIP + EXIF 提取 + 几何信息」。
 *
 * 产出规格与 scripts/prepare-assets.py 完全一致，所以上传的图和
 * 之前用脚本处理的历史图在前台表现是同一种：
 *   {slug}.jpg     长边 1600  q82  渐进式  —— 灯箱 / 首屏
 *   {slug}-md.jpg  长边 1000  q80  渐进式  —— 画廊网格
 *   {slug}-sm.jpg  长边 560   q78          —— 移动端网格
 *   LQIP           20px 宽 高斯模糊 1.1  q42 → data-URI
 *
 * EXIF 自动提取：摄影师最烦的就是手打参数，能自动填的绝不让手填。
 */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { config } from '../config.js';

/* ── EXIF 提取与归一化 ─────────────────────────────────────────────────── */

/** 相机厂商名和型号常常重复（"NIKON CORPORATION NIKON Z 7"），去掉冗余前缀 */
function cleanCamera(make = '', model = '') {
  const m = String(make).trim();
  const mo = String(model).trim();
  if (!m) return mo;
  if (!mo) return m;

  // 厂商名的第一个词如果已经出现在型号里，就不再重复
  const brand = m.split(/\s+/)[0];
  if (mo.toUpperCase().startsWith(brand.toUpperCase())) return mo;
  return `${m} ${mo}`.replace(/\s+/g, ' ').trim();
}

/** 光圈：数字 → ƒ/1.8 */
function formatAperture(f) {
  const n = Number(f);
  if (!Number.isFinite(n) || n <= 0) return '';
  const rounded = Math.round(n * 10) / 10;
  return `ƒ/${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}`;
}

/** 快门：0.0166… → 1/60s；30 → 30s */
function formatShutter(exposure) {
  const t = Number(exposure);
  if (!Number.isFinite(t) || t <= 0) return '';
  if (t >= 1) return `${Math.round(t * 10) / 10}s`;
  // 取最接近的常见档位，比 1/62.5s 这种原始值可读得多
  const denom = Math.round(1 / t);
  const common = [1, 2, 4, 8, 15, 30, 60, 125, 250, 500, 1000, 2000, 4000, 8000];
  const nearest = common.reduce((a, b) => (Math.abs(b - denom) < Math.abs(a - denom) ? b : a));
  return `1/${nearest}s`;
}

function formatDate(value) {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}`;
}

/**
 * 把 exif-reader 的输出归一化成前台要用的字段。
 * 注意：不同厂商的字段位置差别很大，每一处都要 optional chaining，
 * 缺字段是常态（手机截图、导出时抹掉 EXIF 的图片都没有）。
 *
 * GPS 坐标刻意不落库（place 恒为 ''）：拍摄地只保留管理员手填的文案，
 * 自动把 EXIF 里的精确坐标发上前台，等于把拍摄者住址级别的信息公开出去。
 */
export function normalizeExif(raw) {
  if (!raw) return {};
  const image = raw.Image || {};
  const photo = raw.Photo || {};
  const exif = raw.exif || {};

  const lens =
    photo.LensModel ||
    photo.LensInfo?.join?.(' ') ||
    [photo.LensMake, photo.LensModel].filter(Boolean).join(' ') ||
    '';

  return {
    camera: cleanCamera(image.Make, image.Model),
    lens: String(lens).replace(/\s+/g, ' ').trim().slice(0, 80),
    focal: photo.FocalLength ? `${Math.round(Number(photo.FocalLength))}mm` : '',
    aperture: formatAperture(exif.FNumber ?? photo.FNumber),
    shutter: formatShutter(exif.ExposureTime ?? photo.ExposureTime),
    iso: (exif.ISO ?? photo.ISOSpeedRatings?.[0] ?? photo.ISOSpeedRatings)
      ? `ISO ${exif.ISO ?? photo.ISOSpeedRatings?.[0] ?? photo.ISOSpeedRatings}`
      : '',
    // 键名必须与 photo 模型的驼峰字段一致（shotDate → shot_date 列）。
    // 这里若写成下划线，上传兜底映射对不上模型 COLUMNS，提取到的日期会被静默丢弃。
    shotDate: formatDate(exif.DateTimeOriginal || image.DateTime || photo.DateTimeOriginal),
    place: '',
  };
}

/** 读取原图的几何与 EXIF。EXIF 解析失败不阻断上传 —— 参数可以手填。 */
export async function readMetadata(filePath) {
  const meta = await sharp(filePath, { failOn: 'none' }).metadata();

  let exifFields = {};
  if (meta.exif) {
    try {
      const { default: exifReader } = await import('exif-reader');
      exifFields = normalizeExif(exifReader(meta.exif));
    } catch (err) {
      console.warn('[imaging] EXIF 解析失败（不影响上传）：', err.message);
    }
  }

  // orientation 5–8 表示图片带旋转，宽高要对调
  const rotated = meta.orientation >= 5 && meta.orientation <= 8;
  const width = rotated ? meta.height : meta.width;
  const height = rotated ? meta.width : meta.height;

  return { width, height, format: meta.format, exif: exifFields };
}

/* ── LQIP ──────────────────────────────────────────────────────────────── */

/**
 * 生成 20px 宽的高斯模糊占位图，返回 data-URI。
 * 这个串会被写进 styles/lqip.css，在 <head> 同步加载，
 * 保证「显影」动效永远有起始帧、不会出现白块。
 */
export async function buildLqip(input, crop = null) {
  let pipe = sharp(input, { failOn: 'none' })
    .rotate(); // 先按 EXIF 转正，否则手机竖拍图会躺倒
  // 与三档派生图共用同一裁切区域：否则带 trimBottom（裁掉 AI 标识）的图，
  // 占位图里仍会残留那条被裁掉的底边，显影起始帧和最终画面不一致。
  if (crop) pipe = pipe.extract(crop);
  const buf = await pipe
    .resize({ width: config.lqipWidth, kernel: 'lanczos3' })
    .blur(1.1)
    .jpeg({ quality: 42, optimize: true })
    .toBuffer();
  return `data:image/jpeg;base64,${buf.toString('base64')}`;
}

/* ── 主处理流程 ────────────────────────────────────────────────────────── */

/**
 * 处理一张上传的原图，写出全部派生文件。
 *
 * @param {string} inputPath  上传到暂存目录的原图路径
 * @param {string} fileBase   磁盘基准名（= photo.slug）
 * @param {object} options
 *   @param {number} options.trimBottom  裁掉底部比例（0–0.2）。用于去掉生成图
 *                                       自带的「AI生成」标识；自己拍的照片保持 0。
 *   @param {number} options.trimTop     裁掉顶部比例
 * @returns 写库所需的几何与文件信息
 */
export async function processPhoto(inputPath, fileBase, options = {}) {
  const trimBottom = clamp01(options.trimBottom, 0, 0.2);
  const trimTop = clamp01(options.trimTop, 0, 0.2);

  const meta = await sharp(inputPath, { failOn: 'none' }).metadata();
  const rotated = meta.orientation >= 5 && meta.orientation <= 8;
  const srcW = rotated ? meta.height : meta.width;
  const srcH = rotated ? meta.width : meta.height;

  const top = Math.round(srcH * trimTop);
  const cropH = srcH - top - Math.round(srcH * trimBottom);
  if (cropH <= 0) throw new Error('裁切比例过大，图片高度不足');

  // 裁切区域只算一次，三档派生图与 LQIP 共用，杜绝两者裁得不一样。
  const crop = { left: 0, top, width: srcW, height: cropH };

  // 基准流水线：转正 + 裁切。后面三档尺寸都从它派生。
  const base = () =>
    sharp(inputPath, { failOn: 'none' })
      .rotate()
      .extract(crop);

  // 产出前先拿到真实尺寸（长边可能不足 1600，此时不放大）。
  // 关键：sharp 的 .metadata() 只描述「输入文件」，不会反映 .rotate()/.extract()
  // 的结果 —— 裁掉底部后它会谎报原始高度，写进库的 width/height/aspect 就全错了。
  // 必须让裁切管道真正跑一次，再读 toBuffer 返回的 info 才是权威尺寸。
  const { info: probe } = await base().toBuffer({ resolveWithObject: true });
  const outW = probe.width;
  const outH = probe.height;

  const imagesDir = config.imagesDir;
  fs.mkdirSync(imagesDir, { recursive: true });

  const written = {};
  for (const [suffix, spec] of Object.entries(config.imageVariants)) {
    const dest = path.join(imagesDir, `${fileBase}${suffix}.jpg`);
    const longEdge = Math.max(outW, outH);

    let pipe = base();
    if (longEdge > spec.longEdge) {
      // 只缩不放：原图本来就小的话，放大只会更糊
      const scale = spec.longEdge / longEdge;
      pipe = pipe.resize({
        width: Math.round(outW * scale),
        height: Math.round(outH * scale),
        kernel: 'lanczos3',
        fit: 'fill',
      });
    }

    await pipe
      .jpeg({ quality: spec.quality, progressive: spec.progressive, optimize: true, mozjpeg: true })
      .toFile(dest);

    written[suffix || 'full'] = { file: dest, bytes: fs.statSync(dest).size };
  }

  const lqip = await buildLqip(inputPath, crop);

  // 保存一张转正后的 1600px 全尺寸作为「原图留档」，
  // 方便日后换比例重新裁切，不用再让用户上传一次
  const archive = path.join(imagesDir, `${fileBase}-source.jpg`);
  await base()
    .resize({ width: Math.min(outW, 1600), withoutEnlargement: true })
    .jpeg({ quality: 90, optimize: true })
    .toFile(archive);

  return {
    width: outW,
    height: outH,
    aspect: Number((outW / outH).toFixed(4)),
    bytesFull: written.full.bytes,
    lqip,
    variants: written,
  };
}

function clamp01(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(Math.max(n, min), max);
}

/* ── LQIP 样式表重建 ───────────────────────────────────────────────────── */

/**
 * 由数据库里的全部已发布照片重建 styles/lqip.css。
 * 每次增删改照片后调用，保证占位图与磁盘上的图片始终一致。
 */
export function regenerateLqipCss(rows) {
  const header = `/*! 低质量占位图（LQIP）—— 由后台自动生成，请勿手工编辑。
 *  「显影」动效的起始帧：照片本体加载完成前先铺一层 20px 模糊底，
 *  再让清晰的影像从中浮出来。 */

`;
  const rules = rows
    .filter((r) => r.lqip)
    .map((r) => `[data-lqip="${r.slug}"] {\n  /* ${r.width}×${r.height} */\n  background-image: url("${r.lqip}");\n}`)
    .join('\n\n');

  const css = header + rules + '\n';
  fs.mkdirSync(path.dirname(config.lqipCss), { recursive: true });
  fs.writeFileSync(config.lqipCss, css, 'utf8');
  return { count: rows.filter((r) => r.lqip).length, bytes: Buffer.byteLength(css) };
}

/** 删除一张照片的全部派生文件 */
export function removePhotoFiles(fileBase) {
  const removed = [];
  const candidates = [
    `${fileBase}.jpg`,
    `${fileBase}-md.jpg`,
    `${fileBase}-sm.jpg`,
    `${fileBase}-source.jpg`,
  ];
  for (const name of candidates) {
    const p = path.join(config.imagesDir, name);
    if (fs.existsSync(p)) {
      fs.unlinkSync(p);
      removed.push(name);
    }
  }
  return removed;
}

/** 检查磁盘上派生文件是否齐全（后台「体检」用） */
export function checkPhotoFiles(fileBase) {
  const imagesDir = config.imagesDir;
  const expected = [`${fileBase}.jpg`, `${fileBase}-md.jpg`, `${fileBase}-sm.jpg`];
  const missing = expected.filter((n) => !fs.existsSync(path.join(imagesDir, n)));
  const sizes = {};
  for (const n of expected) {
    const p = path.join(imagesDir, n);
    if (fs.existsSync(p)) sizes[n] = fs.statSync(p).size;
  }
  return { ok: missing.length === 0, missing, sizes };
}
