/**
 * 站点设置（键值对）
 * ---------------------------------------------------------------------------
 * 署名、邮箱、社交链接这些「改一处、全站生效」的内容。
 *
 * 为什么用键值表而不是固定列表：
 *   以后想加一个「页脚备案号」「统计代码」之类的字段，不用改表结构。
 * 代价是类型只能是字符串 —— 结构化数据（社交链接数组）用 JSON 序列化后存。
 */
import { all, run, tx } from '../db/index.js';

/** 默认值。首次启动时写入数据库；数据库里已有的值永远优先。 */
export const SETTING_DEFAULTS = {
  photographer: '摄影师名',
  photographer_latin: 'PHOTOGRAPHER',
  site_name: '站点名',
  site_name_latin: 'SITE NAME',
  tagline: '以光为墨，以银盐为纸',
  email: 'hello@example.com',
  city: '杭州',
  location_label: '杭州',
  site_title: '显影 · 摄影作品集',
  site_description: '一个关于光、时间与观看方式的摄影作品集。收录人像、风景、街头与静物四个系列，以及拍摄手记。',
  social_json: JSON.stringify([
    { label: 'Instagram', href: '#' },
    { label: '小红书', href: '#' },
    { label: '图虫', href: '#' },
    { label: '500px', href: '#' },
  ]),
  about_intro: '',
  /** 关于页正文，Markdown。放在设置里而不是写死在模板 —— 自媒体人改自述的频率很高 */
  about_body: '',
  footer_note: '本站不追踪、不使用 Cookie，也没有广告',
  icp_record: '',
};

/** 全量读取，与默认值合并（缺键自动兜底，老库不会因为少字段而报错） */
export function getSettings() {
  const rows = all('SELECT key, value FROM setting');
  const map = { ...SETTING_DEFAULTS };
  for (const r of rows) map[r.key] = r.value;

  return {
    ...map,
    social: safeJson(map.social_json, []),
  };
}

/** 批量写入。只写白名单里的键，防止 API 被用来注入任意键。 */
export function setSettings(patch) {
  const entries = Object.entries(patch).filter(([k]) => k in SETTING_DEFAULTS);
  if (entries.length === 0) return 0;

  tx(() => {
    for (const [key, value] of entries) {
      run(
        `INSERT INTO setting (key, value, updated_at)
         VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         ON CONFLICT(key) DO UPDATE
            SET value = excluded.value, updated_at = excluded.updated_at`,
        [key, typeof value === 'string' ? value : JSON.stringify(value)]
      );
    }
  });

  return entries.length;
}

/** 社交链接单独处理：它是数组，走 JSON */
export function setSocial(list) {
  const clean = (Array.isArray(list) ? list : [])
    .filter((x) => x && typeof x.label === 'string')
    .slice(0, 12)
    .map((x) => ({
      label: String(x.label).slice(0, 24),
      href: String(x.href || '#').slice(0, 300),
    }));
  return setSettings({ social_json: JSON.stringify(clean) });
}

function safeJson(text, fallback) {
  try {
    const v = JSON.parse(text);
    return v ?? fallback;
  } catch {
    return fallback;
  }
}
