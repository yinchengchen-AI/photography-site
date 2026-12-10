/**
 * 模板辅助函数
 * ---------------------------------------------------------------------------
 * 全部挂到 res.locals 上，视图里直接调用。
 * 放在这里而不是写进 EJS：这些逻辑有分支、要转义、要复用，
 * 塞进模板会变成一坨难以测试的内联 JS。
 */
import { config } from './config.js';

/**
 * 生成站点绝对地址，供 canonical / og:image 使用。
 * 优先用配置的 SITE_URL —— 请求里的 Host 头可以被客户端伪造，
 * 直接用它拼 canonical 会让搜索引擎把任意域名当成规范地址。
 * 只有本地开发（没配 SITE_URL）时才退回请求的 protocol + host。
 */
export function absoluteUrl(req, pathname = '/') {
  const origin = config.siteUrl || `${req.protocol}://${req.get('host')}`;
  return `${origin}${pathname.startsWith('/') ? pathname : `/${pathname}`}`;
}

/** 三档尺寸的路径。suffix: '' | '-md' | '-sm' */
export function img(slug, suffix = '') {
  return `/assets/images/${slug}${suffix}.jpg`;
}

/** srcset：让浏览器按容器宽度自己挑档位 */
export function srcset(slug) {
  return [
    `${img(slug, '-sm')} 560w`,
    `${img(slug, '-md')} 1000w`,
    `${img(slug)} 1600w`,
  ].join(', ');
}

/** 等宽元数据行：35mm · ƒ/1.8 · 1/60s · ISO 1600 */
export function exifLine(photo) {
  return [photo.focal, photo.aperture, photo.shutter, photo.iso].filter(Boolean).join(' · ');
}

/** 中文日期：2026-03-12 → 2026.03.12 */
export function fmtDate(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
}

/** 相对时间的粗粒度表达，用于后台列表 */
export function timeAgo(value) {
  if (!value) return '';
  const ms = Date.now() - new Date(value).getTime();
  if (Number.isNaN(ms)) return '';
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  return fmtDate(value);
}

/** 转义 —— 拼 HTML 字符串时必须走它 */
export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 链接协议白名单。
 * 「只有管理员能写正文」不等于链接就安全 —— 一段从外面复制来的
 * javascript: 链接照样会被渲染成可点的 href。只放行 http/https/mailto
 * 和站内路径（/ 或 # 开头，但排除 // 这种协议相对地址），
 * 其余一律剥掉 href 降级为纯文本。
 */
function safeHref(url) {
  const v = String(url).trim().toLowerCase();
  if (/^https?:/.test(v) || v.startsWith('mailto:')) return true;
  if (v.startsWith('#')) return true;
  if (v.startsWith('/') && !v.startsWith('//')) return true;
  return false;
}

/**
 * 图片地址白名单，与 safeHref 同理。
 * 链接做了协议校验，图片却没有 —— 从别处粘贴来的 `javascript:` 或
 * `data:image/svg+xml` 地址一样会被渲染进 src。这里只放行 HTTPS 外链、
 * 站内路径与相对路径；显式协议、协议相对地址和反斜杠路径一律拒绝，
 * 不合法就降级成纯文本 alt。外链必须与 index.js 的 img-src CSP 保持一致。
 */
function safeImageSrc(url) {
  const v = String(url).trim().toLowerCase();
  if (v.startsWith('//') || v.includes('\\')) return false;
  if (v.startsWith('https:')) return true;
  if (/^[a-z][a-z\d+.-]*:/.test(v)) return false;
  return true;
}

/**
 * Markdown 子集渲染
 * ---------------------------------------------------------------------------
 * 只支持手记真正会用到的语法：标题、段落、粗体、斜体、行内代码、
 * 引用块、无序/有序列表、图片、链接、分隔线。
 *
 * 为什么不装 marked + DOMPurify：
 *   正文只有管理员能写，XSS 的威胁模型并不成立；
 *   真正的风险是「误贴一段 HTML 把页面搞崩」。
 *   先整体转义再按语法重建标签，从根上杜绝了标签注入，
 *   而且不需要维护两个几百 KB 的依赖。
 */
export function markdown(source) {
  if (!source) return '';

  const lines = String(source).replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;

  const inline = (text) =>
    esc(text)
      // 行内代码先处理，避免里面的 * 被当成强调
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      // 图片也要过白名单：alt 与 url 此刻都已 esc 过，直接回填安全
      .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, url) =>
        safeImageSrc(url)
          ? `<img src="${url}" alt="${alt}" loading="lazy" decoding="async">`
          : alt
      )
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, text, url) =>
        safeHref(url)
          ? `<a class="link-sweep" href="${url}" rel="noopener noreferrer">${text}</a>`
          : text
      );

  while (i < lines.length) {
    const line = lines[i];

    // 空行
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // 分隔线
    if (/^\s*(---|\*\*\*)\s*$/.test(line)) {
      out.push('<hr class="hairline">');
      i += 1;
      continue;
    }

    // 标题
    const heading = line.match(/^(#{2,4})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    // 引用块（连续行合并）
    if (/^\s*>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      const last = buf[buf.length - 1];
      const citeMatch = last && last.match(/^\s*——\s*(.+)$/);
      const body = citeMatch ? buf.slice(0, -1) : buf;
      out.push(
        `<blockquote>${body.map(inline).join('<br>')}` +
          (citeMatch ? `<cite>—— ${esc(citeMatch[1])}</cite>` : '') +
          '</blockquote>'
      );
      continue;
    }

    // 无序列表
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^\s*[-*+]\s+/, ''))}</li>`);
        i += 1;
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // 有序列表
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^\s*\d+[.)]\s+/, ''))}</li>`);
        i += 1;
      }
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // 图片独占一行 → figure
    const solo = line.trim().match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
    if (solo) {
      const src = safeImageSrc(solo[2]) ? esc(solo[2]) : '';
      out.push(
        src
          ? `<figure><img src="${src}" alt="${esc(solo[1])}" loading="lazy" decoding="async"></figure>`
          : `<p>${esc(solo[1])}</p>`
      );
      i += 1;
      continue;
    }

    // 段落（连续非空行合并，单换行渲染成 <br>）
    const para = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*(#{2,4}\s|>|[-*+]\s|\d+[.)]\s|---|\*\*\*)/.test(lines[i])
    ) {
      para.push(lines[i]);
      i += 1;
    }
    if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`);
  }

  return out.join('\n');
}

/** 纯文本摘要（用于 meta description / 列表摘要） */
export function excerpt(text, max = 120) {
  const plain = String(text || '')
    .replace(/[#>*`_\[\]()!-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > max ? `${plain.slice(0, max)}…` : plain;
}

/** 把照片形状转成前台需要的完整对象（含路径与 srcset） */
export function photoView(photo) {
  if (!photo) return null;
  return {
    ...photo,
    src: img(photo.slug),
    srcset: srcset(photo.slug),
    srcMd: img(photo.slug, '-md'),
    ar: photo.aspect ? `${photo.width} / ${photo.height}` : '2 / 3',
    exifLine: exifLine(photo),
  };
}

/** 把 setting 里的中文占位替换成真实值 —— 用于 title 之类的拼装 */
export function siteTitle(s, pageTitle) {
  return pageTitle ? `${pageTitle} · ${s.site_name}` : s.title || s.site_title;
}

export const helpers = {
  absoluteUrl,
  img,
  srcset,
  exifLine,
  fmtDate,
  timeAgo,
  esc,
  markdown,
  excerpt,
  photoView,
  siteTitle,
};
