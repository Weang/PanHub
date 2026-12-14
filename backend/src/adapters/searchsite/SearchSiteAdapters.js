/**
 * 作品站搜索适配器：片库（4k.pianku.online）与 SeedHub（seedhub.cc）。
 *
 * 参考 MoviePilot 插件 odomu/moviepilot-plugins 的 cloudsubscribe/search/{pianku,seedhub} 实现：
 * - 搜索列表是普通 HTML + 正则解析，无需浏览器；
 * - 详情页的真网盘链接需要过盾/JS 解析，这里只做「尽力提取」——
 *   能从 HTML 里直接找到网盘分享链接就用，找不到则保留作品详情页链接（cloudType='site'），
 *   自动选优（需要 shareId）不会采用这类占位条目，避免误转存。
 */
import { request } from '../http.js';
import { logger as rootLogger } from '../../utils/logger.js';
import { Errors } from '../../utils/errors.js';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36';
const HEADERS = { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' };
const TIMEOUT = 30000;

function normalizeBase(value, fallback) {
  const v = String(value || '').trim().replace(/\/+$/, '');
  if (!v) return fallback;
  return /^https?:\/\//i.test(v) ? v : `https://${v}`;
}

/** 从 HTML 里尽力提取网盘分享链接（常见国内网盘） */
function extractPanLink(html) {
  if (!html) return null;
  const patterns = [
    /https?:\/\/pan\.quark\.cn\/s\/[A-Za-z0-9_-]{6,}/i,
    /https?:\/\/drive\.uc\.cn\/s\/[A-Za-z0-9_-]{6,}/i,
    /https?:\/\/www\.aliyundrive\.com\/s\/[A-Za-z0-9_-]{6,}/i,
    /https?:\/\/alipan\.com\/s\/[A-Za-z0-9_-]{6,}/i,
    /https?:\/\/www\.123pan\.com\/s\/[A-Za-z0-9_-]{6,}/i,
    /https?:\/\/caiyun\.139\.com\/s\/[A-Za-z0-9_-]{6,}/i,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m) {
      const url = m[0];
      let cloudType = 'other';
      if (/quark/i.test(url)) cloudType = 'quark';
      else if (/uc\.cn/i.test(url)) cloudType = 'uc';
      else if (/aliyun|alipan/i.test(url)) cloudType = 'aliyun';
      else if (/123pan/i.test(url)) cloudType = '123';
      else if (/139\.com/i.test(url)) cloudType = 'mobile';
      return { url, cloudType };
    }
  }
  return null;
}

function clean(text) {
  return String(text || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').trim();
}

/** 片库：/vodsearch/{kw}----------1---.html → 正则提取 /voddetail/{id}.html */
export class PiankuAdapter {
  constructor({ baseUrl = 'https://4k.pianku.online', logger = rootLogger } = {}) {
    this.baseUrl = normalizeBase(baseUrl, 'https://4k.pianku.online');
    this.logger = logger;
  }

  get configured() { return Boolean(this.baseUrl); }

  async search({ keyword, resolveDetail = false } = {}) {
    const kw = String(keyword || '').trim();
    if (!kw) throw Errors.validation('搜索关键词不能为空');
    const url = `${this.baseUrl}/vodsearch/${encodeURIComponent(kw)}----------1---.html`;
    let html = '';
    try {
      const res = await request(url, { headers: HEADERS, timeout: TIMEOUT, retries: 1 });
      html = res.text || '';
    } catch (error) {
      this.logger.warn('片库搜索失败', { message: error.message });
      return { items: [], total: 0 };
    }
    const re = /href="[^"]*\/voddetail\/(\d+)\.html"[^>]*title="([^"]*)"/gi;
    const seen = new Set();
    const items = [];
    let m;
    while ((m = re.exec(html)) && items.length < 40) {
      const id = m[1];
      if (seen.has(id)) continue;
      seen.add(id);
      const detailUrl = `${this.baseUrl}/voddetail/${id}.html`;
      const item = {
        title: clean(m[2]), description: '片库作品页（网盘链接需过盾，可打开详情页获取）',
        cloudType: 'site', url: detailUrl, accessCode: null, source: 'pianku',
      };
      if (resolveDetail) {
        try {
          const d = await request(detailUrl, { headers: HEADERS, timeout: TIMEOUT, retries: 0 });
          const pan = extractPanLink(d.text || '');
          if (pan) { item.cloudType = pan.cloudType; item.url = pan.url; item.description = '片库'; }
        } catch { /* 详情页过盾失败，保留作品页 */ }
      }
      items.push(item);
    }
    return { items, total: items.length };
  }
}

/** SeedHub：/s/{kw}/ → 作品列表 → /movies/{id}/ */
export class SeedhubAdapter {
  constructor({ baseUrl = 'https://www.seedhub.cc', logger = rootLogger } = {}) {
    this.baseUrl = normalizeBase(baseUrl, 'https://www.seedhub.cc');
    this.logger = logger;
  }

  get configured() { return Boolean(this.baseUrl); }

  async search({ keyword, resolveDetail = false } = {}) {
    const kw = String(keyword || '').trim();
    if (!kw) throw Errors.validation('搜索关键词不能为空');
    const url = `${this.baseUrl}/s/${encodeURIComponent(kw)}/`;
    let html = '';
    try {
      const res = await request(url, { headers: HEADERS, timeout: TIMEOUT, retries: 1 });
      html = res.text || '';
    } catch (error) {
      this.logger.warn('SeedHub 搜索失败', { message: error.message });
      return { items: [], total: 0 };
    }
    const re = /href="\/movies\/(\d+)\/"[^>]*>([\s\S]*?)<\/a>/gi;
    const seen = new Set();
    const items = [];
    let m;
    while ((m = re.exec(html)) && items.length < 40) {
      const id = m[1];
      if (seen.has(id)) continue;
      seen.add(id);
      const title = clean(m[2]);
      if (!title) continue;
      const detailUrl = `${this.baseUrl}/movies/${id}/`;
      const item = {
        title, description: 'SeedHub 作品页（网盘链接需过盾，可打开详情页获取）',
        cloudType: 'site', url: detailUrl, accessCode: null, source: 'seedhub',
      };
      if (resolveDetail) {
        try {
          const d = await request(detailUrl, { headers: HEADERS, timeout: TIMEOUT, retries: 0 });
          const pan = extractPanLink(d.text || '');
          if (pan) { item.cloudType = pan.cloudType; item.url = pan.url; item.description = 'SeedHub'; }
        } catch { /* 过盾失败，保留作品页 */ }
      }
      items.push(item);
    }
    return { items, total: items.length };
  }
}
