/**
 * 前台页面路由（服务端渲染）
 * ---------------------------------------------------------------------------
 * 为什么是 SSR 而不是「静态 HTML + 前端 fetch」：
 *   这个站的图片就是内容本身，必须被搜索引擎和社交平台抓取到。
 *   纯前端渲染会让首屏 HTML 里没有作品信息，等于把 SEO 和分享卡片全丢掉。
 *   SSR 同时保留了「无 JS 也能完整阅读」这个属性。
 *
 * 性能靠 Nginx 的 proxy_cache 补回来（见部署文档）：
 * 页面渲染结果缓存在 Nginx 层，命中时根本不经过 Node。
 * 发布内容后调 POST /api/admin/site/rebuild 或让缓存自然过期。
 */
import express from 'express';
import * as Photos from '../models/photos.js';
import * as Albums from '../models/albums.js';
import * as Posts from '../models/posts.js';
import { listGear, listMilestones } from '../models/about.js';
import { photoView, siteTitle, excerpt, helpers } from '../views-helpers.js';

export const pagesRouter = express.Router();

/* ── 首页 ─────────────────────────────────────────────────────────────── */

pagesRouter.get('/', (req, res) => {
  const s = req.site.settings;

  const published = Photos.listPhotos({ status: 'published', limit: 500 });
  const featuredAll = Photos.listPhotos({ status: 'published', featured: true, limit: 12 });

  // 没有单独指定推荐位时，退回用最新发布的作品，保证首屏永远不空
  const featured = (featuredAll.length ? featuredAll : published.slice(0, 6)).map(photoView);
  const hero = featured[0] || photoView(published[0]) || null;

  const series = Albums.listAlbumsWithCounts()
    .filter((a) => a.photoCount > 0)
    .slice(0, 3)
    .map((album) => {
      const inAlbum = published.filter((p) => p.albumSlug === album.slug);
      const coverRow = album.coverSlug
        ? published.find((p) => p.slug === album.coverSlug)
        : inAlbum[0] || published.find((p) => p.albumSlug === album.slug);
      return { album, cover: coverRow ? photoView(coverRow) : null };
    });

  const notes = Posts.listPublishedPosts(3);

  // 底片编码条：由真实作品参数派生，不是写死的装饰文案
  const marquee = featured.slice(0, 6).map((p) => ({
    label: p.camera || p.title,
    text: [p.focal, p.aperture, p.shutter, p.iso].filter(Boolean).join(' · '),
  }));

  res.render('index', {
    title: s.site_title,
    description: s.site_description,
    canonical: `${req.protocol}://${req.get('host')}/`,
    preloadImage: hero ? hero.src : null,
    hero,
    series,
    featured,
    notes,
    marquee,
    manifesto:
      '我拍得最多的，是那些几乎什么都没发生的画面。一个下午的光斜穿过空房间，陌生人等红灯时垂下的手，雾把山脊一层层吃掉的过程——它们不提供答案，只是提醒我：注意看。',
    totalPublished: published.length,
  });
});

/* ── 画廊 ─────────────────────────────────────────────────────────────── */

const GALLERY_PAGE_SIZE = 60;

pagesRouter.get('/gallery', (req, res, next) => {
  const s = req.site.settings;
  const albums = Albums.listAlbumsWithCounts();

  const requested = String(req.query.cat || 'all');
  const valid = albums.some((a) => a.slug === requested);
  const activeCat = valid ? requested : 'all';
  const activeAlbum = activeCat === 'all' ? null : albums.find((a) => a.slug === activeCat);

  // 每页 60 张：首屏 SSR 一页保住 SEO 与无 JS 可用性，
  // 其余由前端滚动到底时按页取回片段（?partial=1，见下）
  const filter = { status: 'published', albumId: activeAlbum?.id };
  const total = Photos.countPhotos(filter);
  const totalPages = Math.max(1, Math.ceil(total / GALLERY_PAGE_SIZE));
  const page = Math.max(1, Math.min(parseInt(req.query.page, 10) || 1, totalPages));
  const photos = Photos.listPhotos({
    ...filter,
    limit: GALLERY_PAGE_SIZE,
    offset: (page - 1) * GALLERY_PAGE_SIZE,
  }).map(photoView);

  // 无缝加载/筛选的片段请求：只回网格 HTML 与分页元信息，不整页渲染
  if (req.query.partial === '1') {
    return res.render('partials/shot-grid', { photos }, (err, html) => {
      if (err) return next(err);
      res.json({ ok: true, html, page, totalPages, total });
    });
  }

  // 年份区间由作品数据推导，不写死
  const years = Photos.publishedYearRange();
  const yearRange = years
    ? `${years.min} — ${years.max}`
    : `${new Date().getFullYear()}`;

  const label = activeAlbum?.name || '全部作品';
  // 「全部」角标要显示总量而不是当前页数量
  const totalAll = Photos.countPhotos({ status: 'published' });

  res.render('gallery', {
    title: siteTitle(s, `画廊 · ${label}`),
    description: `${label}的摄影作品，支持高清灯箱浏览与完整拍摄参数查看。`,
    canonical: `${req.protocol}://${req.get('host')}/gallery${activeCat === 'all' ? '' : `?cat=${activeCat}`}`,
    albums,
    photos,
    activeCat,
    yearRange,
    page,
    totalPages,
    total,
    totalAll,
  });
});

/* ── 关于 ─────────────────────────────────────────────────────────────── */

pagesRouter.get('/about', (req, res) => {
  const s = req.site.settings;

  // 优先用 slug 为 self-portrait 的已发布照片作为肖像；没有就退回推荐作品。
  // 必须先判 status：getPhotoBySlug 不区分状态，否则草稿/归档照片会漏到关于页。
  const selfPortrait = Photos.getPhotoBySlug('self-portrait');
  const portraitRow =
    (selfPortrait && selfPortrait.status === 'published' ? selfPortrait : null) ||
    Photos.listPhotos({ status: 'published', featured: true, limit: 1 })[0] ||
    Photos.listPhotos({ status: 'published', limit: 1 })[0];

  res.render('about', {
    title: siteTitle(s, '关于'),
    description: `${s.photographer}的自述、常用器材清单与拍摄履历。`,
    canonical: `${req.protocol}://${req.get('host')}/about`,
    portrait: portraitRow ? photoView(portraitRow) : null,
    gear: listGear(),
    milestones: listMilestones(),
  });
});

/* ── 手记列表 ─────────────────────────────────────────────────────────── */

pagesRouter.get('/journal', (req, res) => {
  const s = req.site.settings;
  const posts = Posts.listPublishedPosts(60);

  const featuredRow = posts.find((p) => p.isFeatured) || posts[0] || null;
  // 封面照片被改成草稿/归档后不应在公开列表里露出，解析时按状态过滤
  const withCover = (p) => {
    if (!p) return null;
    const coverRow = p.coverSlug ? Photos.getPhotoBySlug(p.coverSlug) : null;
    return { ...p, cover: coverRow && coverRow.status === 'published' ? photoView(coverRow) : null };
  };

  const feature = withCover(featuredRow);
  const rest = posts.filter((p) => p.id !== featuredRow?.id);

  res.render('journal', {
    title: siteTitle(s, '拍摄手记'),
    description: '拍摄过程中的故事、失败案例与可直接上手的技巧。',
    canonical: `${req.protocol}://${req.get('host')}/journal`,
    posts,
    feature,
    rest,
  });
});

pagesRouter.get('/journal/:slug', (req, res, next) => {
  const s = req.site.settings;
  const post = Posts.getPostBySlug(String(req.params.slug));
  if (!post || post.status !== 'published') return next();

  const coverRow = post.coverSlug ? Photos.getPhotoBySlug(post.coverSlug) : null;
  const cover = coverRow && coverRow.status === 'published' ? photoView(coverRow) : null;

  res.render('post', {
    title: siteTitle(s, post.title),
    description: post.standfirst || excerpt(post.bodyMd, 140),
    canonical: `${req.protocol}://${req.get('host')}/journal/${post.slug}`,
    ogType: 'article',
    ogImage: cover ? `${req.protocol}://${req.get('host')}${cover.src}` : null,
    post,
    cover,
    neighbours: Posts.neighbours(post),
  });
});

/* ── 兼容旧地址 ───────────────────────────────────────────────────────────
   静态站时期的链接是 /gallery.html、/journal-post.html 这种。
   直接 301 到新地址，外部引用与搜索引擎收录都不会断。          */

const LEGACY = {
  '/index.html': '/',
  '/gallery.html': '/gallery',
  '/about.html': '/about',
  '/journal.html': '/journal',
  '/journal-post.html': '/journal',
};

pagesRouter.get(Object.keys(LEGACY), (req, res) => {
  const target = LEGACY[req.path];
  const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
  res.redirect(301, target + query);
});
