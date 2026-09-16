/**
 * 由数据库内容重建派生产物
 * ---------------------------------------------------------------------------
 * 目前只有一件事：重建 styles/lqip.css。
 * 任何会改变「已发布照片集合」的操作（增、删、改状态、换 slug）之后都必须调用，
 * 否则前台会出现：图片已经换了，但显影起始帧还是旧的 —— 视觉上是"图片闪一下"。
 */
import { listForLqip } from '../models/photos.js';
import { regenerateLqipCss } from './imaging.js';

export function rebuildLqip() {
  return regenerateLqipCss(listForLqip());
}
