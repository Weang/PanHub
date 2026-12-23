/**
 * 夸克网盘适配器
 *
 * 协议依据实测（2026-12，网页版 pan.quark.cn 当前接口）：
 *   账号信息  GET  https://pan.quark.cn/account/info?fr=pc&platform=pc
 *   容量      GET  https://drive-pc.quark.cn/1/clouddrive/member?pr=ucpro&fr=pc
 *   列目录    GET  https://drive-pc.quark.cn/1/clouddrive/file/sort?pdir_fid=&_page=&_size=&_fetch_total=1
 *   建目录    POST https://drive-pc.quark.cn/1/clouddrive/file           { pdir_fid, file_name }
 *   重命名    POST https://drive-pc.quark.cn/1/clouddrive/file/rename    { fid, file_name }
 *   移动      POST https://drive-pc.quark.cn/1/clouddrive/file/move      { filelist, to_pdir_fid, action_type:1 }
 *   删除      POST https://drive-pc.quark.cn/1/clouddrive/file/delete    { filelist, action_type:2 }
 *   下载链接  POST https://drive-pc.quark.cn/1/clouddrive/file/download  { fids }
 *   分享 token POST https://drive-h.quark.cn/1/clouddrive/share/sharepage/token   { pwd_id, passcode }
 *   分享列表  GET  https://drive-h.quark.cn/1/clouddrive/share/sharepage/detail
 *   转存      POST https://drive-h.quark.cn/1/clouddrive/share/sharepage/save
 *   任务查询  GET  https://drive-pc.quark.cn/1/clouddrive/task?task_id=&retry_index=
 *
 * 注意：
 * - 这是网页端使用的非公开接口，随时可能变更；变更时只需修改本文件。
 * - 下载直链接口按 UA 区分权益：浏览器 UA 会返回 23018 download file size limit，
 *   必须用客户端 UA（见 DOWNLOAD_UA，2026-12-19 实测与 OpenList 一致）。
 * - Cookie 属于敏感凭据，绝不可写入日志。
 */
import { setTimeout as delay } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import { CloudStorageAdapter } from '../base/CloudStorageAdapter.js';
import { logger as rootLogger } from '../../utils/logger.js';
import { Errors } from '../../utils/errors.js';

const DRIVE_HOST = 'https://drive-pc.quark.cn';
const SHARE_HOST = 'https://drive-h.quark.cn';
const ACCOUNT_HOST = 'https://pan.quark.cn';
const API_PREFIX = '/1/clouddrive';

const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

/**
 * 下载专用 UA：夸克桌面客户端。
 * 关键实测（2026-12-19）：/file/download 接口按 UA 区分权益——
 * 浏览器 UA（DEFAULT_UA）即使账号是 EXP_SVIP 也会返回 23018 download file size limit；
 * 换成客户端 UA 后同一账号、同一文件立即返回 code=0 并给出 CDN 直链（与 OpenList 实现一致）。
 * 仅用于下载链路，列目录/转存等其它接口仍走 DEFAULT_UA，避免影响既有行为。
 */
const DOWNLOAD_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/2.5.20 Chrome/100.0.4896.160 Electron/18.3.5.4-b478491100 Safari/537.36 Channel/pckk_other_ch';
const DOWNLOAD_REFERER = 'https://pan.quark.cn/';

/**
 * 下载分块参数（2026-12-20 实测）：
 * 夸克 CDN 对整文件（无 Range 或开放 Range）的单连接流式下载限速约 0.1MB/s；
 * 定长 Range 分块请求可命中缓存高速通道，10MB × 3 并发实测 ~25MB/s（与 OpenList 同策略：3 并发 / 10MB）。
 */
const DOWNLOAD_PART_SIZE = 10 * 1024 * 1024;
const DOWNLOAD_CONCURRENCY = 3;
const DOWNLOAD_PART_RETRIES = 3;

/** 夸克业务错误码中代表「登录态失效」的集合 */
const AUTH_CODES = new Set([31001, 31002, 31003, 31004]);
/** 需要重试的瞬时错误码（风控 / 限频 / 服务繁忙） */
const RETRY_CODES = new Set([121, 429, 500, 50000, 50001]);

/**
 * 阿里云盘系 profile。UC 与夸克协议完全一致，仅域名 / query / UA / 展示名不同，
 * 因此共用本适配器，由 profile 注入差异（避免复制一整份实现）。
 */
export const FAMILY_PROFILES = {
  quark: {
    provider: 'quark',
    label: '夸克网盘',
    queryParams: { pr: 'ucpro', fr: 'pc' },
    host: 'quark.cn',
    drive: DRIVE_HOST,
    share: SHARE_HOST,
    account: ACCOUNT_HOST,
    userAgent: DEFAULT_UA,
    referer: 'https://pan.quark.cn/',
  },
  uc: {
    provider: 'uc',
    label: 'UC 网盘',
    queryParams: { pr: 'UCBrowser', fr: 'pc', sys: 'darwin', ve: '1.8.6' },
    host: 'uc.cn',
    drive: 'https://pc-api.uc.cn',
    share: 'https://pc-api.uc.cn',
    account: 'https://drive.uc.cn',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) uc-cloud-drive/2.5.20 Chrome/100.0.4896.160 Electron/18.3.5.4 Safari/537.36 Channel/pckk_other_ch',
    referer: 'https://drive.uc.cn/',
  },
};

export class QuarkAdapter extends CloudStorageAdapter {
  constructor({
    cookie = '',
    logger = rootLogger,
    timeoutMs = 25000,
    userAgent = null,
    endpoints = null,
    profile = 'quark',
  } = {}) {
    super({ logger, timeoutMs });
    this.family = FAMILY_PROFILES[profile] || FAMILY_PROFILES.quark;
    this.cookie = String(cookie || '').trim();
    this.userAgent = userAgent || this.family.userAgent;
    // 允许覆盖接口域名，仅用于本地 Mock 与镜像部署，默认走官方地址
    this.endpoints = {
      drive: endpoints?.drive || this.family.drive,
      share: endpoints?.share || this.family.share,
      account: endpoints?.account || this.family.account,
    };
    this.account = null;
    /** 简单节流：云盘对高频请求有风控 */
    this.minIntervalMs = 120;
    this.lastRequestAt = 0;
  }

  get provider() {
    return this.family.provider;
  }

  get familyLabel() {
    return this.family.label;
  }

  get capabilities() {
    return {
      accountInfo: true,
      listDir: true,
      mkdir: true,
      shareResolve: true,
      shareSave: true,
      download: true,
      transfer: true,
    };
  }

  get configured() {
    return Boolean(this.cookie);
  }

  setCookie(cookie) {
    this.cookie = String(cookie || '').trim();
    this.account = null;
  }

  /* ----------------------------- 底层请求 ----------------------------- */

  async #request(url, { method = 'GET', body = null, host = DRIVE_HOST, retries = 2, timeout = null, userAgent = null } = {}) {
    if (!this.configured) {
      throw Errors.validation(`尚未配置${this.familyLabel} Cookie：系统设置 → 网盘`);
    }

    const wait = this.minIntervalMs - (Date.now() - this.lastRequestAt);
    if (wait > 0) await delay(wait);
    this.lastRequestAt = Date.now();

    const headers = {
      Cookie: this.cookie,
      'User-Agent': userAgent || this.userAgent,
      Accept: 'application/json, text/plain, */*',
      Referer: `${host}/`,
    };
    if (body) headers['Content-Type'] = 'application/json';

    let attempt = 0;
    let lastError = null;

    while (attempt <= retries) {
      attempt += 1;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout || this.timeoutMs);
      try {
        const response = await fetch(url, {
          method,
          headers,
          body: body ? JSON.stringify(body) : undefined,
          signal: controller.signal,
          redirect: 'follow',
        });
        const text = await response.text();

        if (response.status === 401 || response.status === 403) {
          throw Errors.upstreamAuth(`${this.familyLabel}登录态已失效，请重新获取 Cookie`, { status: response.status });
        }
        if (response.status === 429) {
          lastError = Errors.upstream(`${this.familyLabel}触发访问频率限制，请稍后重试`, { status: 429 });
        } else if (!response.ok) {
          // 夸克把「分享已取消 / 失效」等业务错误也放在 404 的响应体里，
          // 若只报 HTTP 状态码，用户完全看不出原因。尽量透出 message。
          let bizMessage = '';
          let bizCode = null;
          try {
            const parsed = JSON.parse(text);
            bizMessage = String(parsed?.message || '');
            bizCode = parsed?.code ?? null;
          } catch {
            /* 非 JSON 响应体，保持原样 */
          }
          const detail = bizMessage ? `：${bizMessage}` : '';
          const error = Errors.upstream(`${this.familyLabel}请求失败 HTTP ${response.status}${detail}`, {
            status: response.status,
            code: bizCode,
            body: text.slice(0, 200),
          });
          // 4xx 且带明确业务消息（如好友已取消分享）属于确定性失败，重试无意义
          if (response.status >= 400 && response.status < 500 && bizMessage) throw error;
          lastError = error;
        } else {
          let payload;
          try {
            payload = JSON.parse(text);
          } catch {
            throw Errors.upstream(`${this.familyLabel}返回了非 JSON 内容`, { body: text.slice(0, 200) });
          }

          // 夸克有两类响应：{ code: 0, status: 200 } 与 { code: 'OK', success: true }
          const rawCode = payload.code;
          const numericCode = Number(rawCode);
          const codeOk =
            rawCode === 0 ||
            rawCode === 200 ||
            String(rawCode).toUpperCase() === 'OK' ||
            rawCode === undefined ||
            rawCode === null;
          const successFlag = payload.success === undefined ? true : payload.success === true;

          if (codeOk && successFlag) return payload;

          const message = payload.message || (Number.isFinite(numericCode) ? `错误码 ${numericCode}` : String(rawCode));
          if (/require login|not login|登录|未登录/i.test(String(message)) || String(rawCode) === '401') {
            throw Errors.upstreamAuth(`${this.familyLabel}登录态已失效：${message}`);
          }
          if (AUTH_CODES.has(numericCode)) {
            throw Errors.upstreamAuth(`${this.familyLabel}登录态已失效：${message}`, { code: numericCode });
          }
          if (RETRY_CODES.has(numericCode) && attempt <= retries) {
            lastError = Errors.upstream(`${this.familyLabel}返回 ${message}`, { code: numericCode });
          } else {
            throw Errors.upstream(`${this.familyLabel}接口错误：${message}`, {
              code: Number.isFinite(numericCode) ? numericCode : String(rawCode),
              url: url.split('?')[0],
            });
          }
        }
      } catch (error) {
        if (error?.name === 'AppError') throw error;
        if (error?.name === 'AbortError') {
          lastError = Errors.upstream(`${this.familyLabel}请求超时`);
        } else {
          lastError = Errors.upstream(`${this.familyLabel}网络错误：${error.message}`);
        }
      } finally {
        clearTimeout(timer);
      }

      if (attempt <= retries) await delay(400 * attempt);
    }

    throw lastError || Errors.upstream(`${this.familyLabel}请求失败`);
  }

  #qs(params) {
    const search = new URLSearchParams({ ...this.family.queryParams, ...params });
    return search.toString();
  }

  /* ----------------------------- 账号 ----------------------------- */

  async getAccountInfo({ refresh = false } = {}) {
    if (this.account && !refresh) return this.account;

    const payload = await this.#request(
      `${this.endpoints.account}/account/info?${this.#qs({ platform: 'pc' })}`,
      { host: this.endpoints.account },
    );

    if (!payload.success || !payload.data) {
      throw Errors.upstreamAuth(`${this.familyLabel} Cookie 无效或已过期，请重新获取`);
    }

    let quota = { total: null, used: null };
    try {
      const member = await this.#request(
        `${this.endpoints.drive}${API_PREFIX}/member?${this.#qs({ fetch_subscribe: 'true', fetch_identity: 'true' })}`,
      );
      const data = member?.data?.data || member?.data || {};
      quota = {
        total: Number(data.total_capacity) || null,
        used: Number(data.use_capacity) || null,
      };
    } catch (error) {
      this.logger.debug(`读取${this.familyLabel}容量失败`, { message: error.message });
    }

    this.account = {
      provider: 'quark',
      nickname: payload.data.nickname || null,
      avatar: payload.data.avatarUri || null,
      memberType: payload.data.member_type || null,
      quotaTotal: quota.total,
      quotaUsed: quota.used,
      checkedAt: new Date().toISOString(),
    };
    return this.account;
  }

  /* ----------------------------- 目录 ----------------------------- */

  async listDir({ pdirFid = '0', page = 1, pageSize = 50, sort = 'file_type:asc,updated_at:desc' } = {}) {
    const payload = await this.#request(
      `${this.endpoints.drive}${API_PREFIX}/file/sort?${this.#qs({
        pdir_fid: String(pdirFid || '0'),
        _page: String(page),
        _size: String(pageSize),
        _fetch_total: '1',
        _sort: sort,
      })}`,
    );

    const list = payload?.data?.list || [];
    return {
      items: list.map(toCloudFile),
      total: Number(payload?.metadata?._total) || list.length,
      page: Number(payload?.metadata?._page) || page,
      pageSize: Number(payload?.metadata?._size) || pageSize,
    };
  }

  /** 递归遍历。onPage({ depth, parentFid, items }) 可用于记录进度 */
  async walk({ rootFid = '0', maxDepth = 6, onPage = null, maxItems = 20000 } = {}) {
    const files = [];
    const queue = [{ fid: String(rootFid || '0'), path: '', depth: 0 }];

    while (queue.length) {
      const current = queue.shift();
      if (current.depth > maxDepth) continue;

      let page = 1;
      let fetched = 0;
      let total = null;

      while (page <= 200) {
        const listing = await this.listDir({ pdirFid: current.fid, page, pageSize: 100 });
        if (total === null) total = listing.total;
        if (!listing.items.length) break;

        for (const item of listing.items) {
          const path = current.path ? `${current.path}/${item.name}` : item.name;
          const entry = { ...item, path, parentFid: current.fid, depth: current.depth };
          files.push(entry);
          if (item.isDir) queue.push({ fid: item.fid, path, depth: current.depth + 1 });
          if (files.length >= maxItems) return files;
        }

        fetched += listing.items.length;
        if (onPage) {
          onPage({ depth: current.depth, parentFid: current.fid, path: current.path, fetched, total, items: listing.items });
        }
        if (total !== null && fetched >= total) break;
        if (listing.items.length < 100) break;
        page += 1;
      }
    }

    return files;
  }

  async mkdir({ parentFid = '0', name }) {
    const payload = await this.#request(`${this.endpoints.drive}${API_PREFIX}/file?${this.#qs()}`, {
      method: 'POST',
      body: { pdir_fid: String(parentFid || '0'), file_name: String(name), dir_path: '', dir_init_lock: false },
    });
    const fid = payload?.data?.fid;
    if (!fid) throw Errors.upstream(`${this.familyLabel}创建目录未返回 fid`);
    return { fid, name: String(name), parentFid: String(parentFid || '0') };
  }

  async rename({ fid, name }) {
    await this.#request(`${this.endpoints.drive}${API_PREFIX}/file/rename?${this.#qs()}`, {
      method: 'POST',
      body: { fid, file_name: String(name) },
    });
    return { fid, name: String(name) };
  }

  async move({ fids = [], toPdirFid = '0' }) {
    if (!fids.length) return { moved: 0 };
    await this.#request(`${this.endpoints.drive}${API_PREFIX}/file/move?${this.#qs()}`, {
      method: 'POST',
      body: { action_type: 1, filelist: fids, to_pdir_fid: String(toPdirFid || '0'), exclude_fids: [] },
    });
    return { moved: fids.length, toPdirFid: String(toPdirFid) };
  }

  /** 删除（进入回收站，不是永久删除） */
  async remove({ fids = [] }) {
    if (!fids.length) return { removed: 0 };
    await this.#request(`${this.endpoints.drive}${API_PREFIX}/file/delete?${this.#qs()}`, {
      method: 'POST',
      body: { action_type: 2, filelist: fids, exclude_fids: [] },
    });
    return { removed: fids.length };
  }

  /**
   * 获取下载直链。
   * 返回的链接需要携带相同 UA 与 Cookie 才能下载，且有时效。
   */
  async getDownloadUrl({ fids = [] }) {
    if (!fids.length) throw Errors.validation('需要至少一个文件 fid');
    try {
      // 下载直链接口按 UA 区分权益：浏览器 UA 会被 23018 拦截，必须用客户端 UA。
      const payload = await this.#request(`${this.endpoints.drive}${API_PREFIX}/file/download?${this.#qs()}`, {
        method: 'POST',
        body: { fids },
        userAgent: this.provider === 'quark' ? DOWNLOAD_UA : this.userAgent,
      });
      const list = payload?.data || [];
      return list.map((item) => ({ fid: item.fid, downloadUrl: item.download_url, fileName: item.file_name }));
    } catch (error) {
      // 23018 = 账号权益限制，明确告知，不伪装成成功
      if (error.details?.code === 23018 || String(error.message).includes('download file size limit')) {
        throw Errors.unsupported(
          `${this.familyLabel}下载接口拒绝了该文件（download file size limit）：已使用客户端 UA，若仍出现请检查账号权益或稍后重试`,
        );
      }
      throw error;
    }
  }

  /**
   * 下载单个文件到本地路径。直链需要带上与接口相同的 UA / Cookie。
   *
   * 优先按定长 Range 分块并发下载（夸克 CDN 对整文件单连接流式限速约 0.1MB/s，
   * 定长分块可走高速缓存通道）；若服务端忽略 Range（返回 200），退化为单流顺序写入。
   * 返回实际写入字节数；账号权益不足时 getDownloadUrl 会明确报错。
   */
  async downloadTo({ fid, destPath, onProgress = null, shouldAbort = null, startAt = 0 }) {
    const links = await this.getDownloadUrl({ fids: [fid] });
    const link = links.find((item) => String(item.fid) === String(fid));
    if (!link?.downloadUrl) throw Errors.upstream('未获取到文件下载直链');

    const ua = this.provider === 'quark' ? DOWNLOAD_UA : this.userAgent;
    const baseHeaders = {
      'User-Agent': ua,
      Cookie: this.cookie,
      Referer: this.family.referer || DOWNLOAD_REFERER,
    };
    const cancelError = () => new Error('下载已取消');
    const ensureActive = () => {
      if (shouldAbort?.()) throw cancelError();
    };

    await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
    ensureActive();

    // 续传起点：只有本地已有残缺文件且大小足够时才按 startAt 续传，否则从头下载
    let startOffset = Math.max(0, Math.floor(Number(startAt) || 0));
    if (startOffset > 0) {
      try {
        const stat = await fs.promises.stat(destPath);
        if (!stat.isFile() || stat.size < startOffset) startOffset = 0;
      } catch {
        startOffset = 0;
      }
    }

    // 取消/暂停轮询：大文件/慢链路下也能及时中断在途请求
    const controller = new AbortController();
    const abortTimer = shouldAbort
      ? setInterval(() => {
        if (shouldAbort()) controller.abort();
      }, 300)
      : null;
    // 不 unref：取消轮询本身需要保活事件循环，否则无 socket 句柄的挂起请求下定时器不会触发

    try {
      // 探测：请求 0-0 的定长 Range。
      // 206 + Content-Range → 支持分块，走按批并发 + 顺序落盘（保证已写字节是连续前缀，支持暂停后续传）；
      // 200 → 服务端忽略 Range，直接顺序写入该响应体（兼容测试 Mock 等，无法续传则从头覆盖）。
      const probe = await fetch(link.downloadUrl, {
        headers: { ...baseHeaders, Range: 'bytes=0-0' },
        redirect: 'follow',
        signal: controller.signal,
      });
      if (!probe.ok || !probe.body) {
        throw Errors.upstream(`下载文件失败：HTTP ${probe.status}`);
      }

      if (probe.status !== 206) {
        if (onProgress && startOffset > 0) onProgress({ received: 0, total: 0 });
        return await this.#writeResponseToFile(probe, { destPath, onProgress, shouldAbort });
      }

      const rangeMatch = /^bytes\s+0-0\/(\d+)$/i.exec(String(probe.headers.get('content-range') || '').trim());
      if (!rangeMatch || Number(rangeMatch[1]) <= 0) {
        // 206 但拿不到总大小：取消探测响应体，改发普通请求顺序写入
        try {
          await probe.body.cancel();
        } catch {
          // 忽略
        }
        const full = await fetch(link.downloadUrl, {
          headers: baseHeaders,
          redirect: 'follow',
          signal: controller.signal,
        });
        if (!full.ok || !full.body) {
          throw Errors.upstream(`下载文件失败：HTTP ${full.status}`);
        }
        return await this.#writeResponseToFile(full, { destPath, onProgress, shouldAbort });
      }

      const total = Number(rangeMatch[1]);
      if (startOffset >= total) startOffset = 0;
      try {
        await probe.body.cancel();
      } catch {
        // 释放探测响应体失败不影响下载
      }

      const remaining = total - startOffset;
      const partCount = Math.ceil(remaining / DOWNLOAD_PART_SIZE);
      const fileHandle = await fs.promises.open(destPath, startOffset > 0 ? 'r+' : 'w');
      let received = startOffset;
      let firstError = null;

      const fetchPartBuffer = async (index) => {
        const start = startOffset + index * DOWNLOAD_PART_SIZE;
        const end = Math.min(total - 1, start + DOWNLOAD_PART_SIZE - 1);
        const expected = end - start + 1;
        let lastError = null;
        for (let attempt = 1; attempt <= DOWNLOAD_PART_RETRIES; attempt += 1) {
          ensureActive();
          try {
            const response = await fetch(link.downloadUrl, {
              headers: { ...baseHeaders, Range: `bytes=${start}-${end}` },
              redirect: 'follow',
              signal: controller.signal,
            });
            if (response.status !== 206) {
              try {
                await response.body?.cancel();
              } catch {
                // 忽略
              }
              throw Errors.upstream(`分块下载失败：HTTP ${response.status}`);
            }
            const buffer = Buffer.from(await response.arrayBuffer());
            if (buffer.length !== expected) {
              throw Errors.upstream(`分块下载不完整：期望 ${expected} 字节，实际 ${buffer.length} 字节`);
            }
            ensureActive();
            return buffer;
          } catch (error) {
            if (shouldAbort?.() || error?.name === 'AbortError') throw cancelError();
            lastError = error;
            if (attempt < DOWNLOAD_PART_RETRIES) await delay(300 * attempt);
          }
        }
        throw lastError || Errors.upstream('分块下载失败');
      };

      try {
        let nextPart = 0;
        while (nextPart < partCount) {
          ensureActive();
          const batch = [];
          for (let i = 0; i < DOWNLOAD_CONCURRENCY && nextPart + i < partCount; i += 1) {
            batch.push(nextPart + i);
          }
          let buffers;
          try {
            buffers = await Promise.all(batch.map((index) => fetchPartBuffer(index)));
          } catch (error) {
            if (!firstError) firstError = error;
            controller.abort();
            throw error;
          }
          // 顺序写入：进度只统计已连续落盘的字节，暂停后可从 received 精确续传
          for (let i = 0; i < batch.length; i += 1) {
            ensureActive();
            const index = batch[i];
            const offset = startOffset + index * DOWNLOAD_PART_SIZE;
            await fileHandle.write(buffers[i], 0, buffers[i].length, offset);
            received += buffers[i].length;
            if (onProgress) onProgress({ received, total });
          }
          nextPart += batch.length;
        }
      } finally {
        await fileHandle.close().catch(() => {});
      }
      return { destPath, bytes: received };
    } catch (error) {
      if (shouldAbort?.() || error?.name === 'AbortError') throw cancelError();
      throw error;
    } finally {
      if (abortTimer) clearInterval(abortTimer);
    }
  }

  /** 顺序写入一个完整响应体（服务端忽略 Range 时的兜底路径） */
  async #writeResponseToFile(response, { destPath, onProgress, shouldAbort }) {
    const total = Number(response.headers.get('content-length') || 0);
    const fileHandle = await fs.promises.open(destPath, 'w');
    const reader = response.body.getReader();
    let received = 0;
    try {
      while (true) {
        if (shouldAbort?.()) {
          await reader.cancel().catch(() => {});
          throw new Error('下载已取消');
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (shouldAbort?.()) {
          await reader.cancel().catch(() => {});
          throw new Error('下载已取消');
        }
        const buffer = Buffer.from(value);
        await fileHandle.write(buffer, 0, buffer.length, received);
        received += buffer.length;
        if (onProgress) onProgress({ received, total });
      }
      return { destPath, bytes: received };
    } finally {
      await fileHandle.close().catch(() => {});
      try {
        reader.releaseLock();
      } catch {
        // 忽略
      }
    }
  }

  /* ----------------------------- 分享 ----------------------------- */

  /** 解析分享：返回 stoken 与顶层文件数 */
  async resolveShare({ shareId, passcode = '' }) {
    const pwdId = String(shareId || '').trim();
    if (!pwdId) throw Errors.validation('分享链接中缺少 pwd_id');

    const payload = await this.#request(`${this.endpoints.share}${API_PREFIX}/share/sharepage/token?${this.#qs()}`, {
      method: 'POST',
      host: this.endpoints.share,
      body: { pwd_id: pwdId, passcode: String(passcode || '') },
    });

    const stoken = payload?.data?.stoken;
    if (!stoken) throw Errors.upstream('分享解析失败：未获取到 stoken', { shareId: pwdId });

    const detail = await this.listShare({ shareId: pwdId, stoken, pdirFid: '0', pageSize: 100 });
    return {
      shareId: pwdId,
      stoken,
      title: detail.title,
      fileCount: detail.total,
      topFiles: detail.items,
    };
  }

  async listShare({ shareId, stoken, pdirFid = '0', page = 1, pageSize = 100 }) {
    const payload = await this.#request(
      `${this.endpoints.share}${API_PREFIX}/share/sharepage/detail?${this.#qs({
        pwd_id: String(shareId),
        stoken: String(stoken),
        pdir_fid: String(pdirFid || '0'),
        force: '0',
        _page: String(page),
        _size: String(pageSize),
        _fetch_banner: '0',
        _fetch_share: '0',
        _fetch_total: '1',
        _sort: 'file_type:asc,updated_at:desc',
      })}`,
      { host: this.endpoints.share },
    );

    const list = payload?.data?.list || [];
    return {
      title: payload?.data?.share?.title || null,
      items: list.map((item) => ({
        ...toCloudFile(item),
        shareFidToken: item.share_fid_token || null,
        includeItems: Number(item.include_items) || 0,
      })),
      total: Number(payload?.metadata?._total) || list.length,
    };
  }

  /** 转存，返回任务 id */
  async saveShare({ shareId, stoken, fids = [], fidTokens = [], toPdirFid = '0' }) {
    if (!fids.length) throw Errors.validation('没有要转存的文件');
    if (fids.length !== fidTokens.length) {
      throw Errors.validation('转存参数不完整：fid 与 share_fid_token 数量不一致');
    }
    const payload = await this.#request(`${this.endpoints.share}${API_PREFIX}/share/sharepage/save?${this.#qs()}`, {
      method: 'POST',
      host: this.endpoints.share,
      body: {
        fid_list: fids,
        fid_token_list: fidTokens,
        to_pdir_fid: String(toPdirFid || '0'),
        pwd_id: String(shareId),
        stoken: String(stoken),
        pdir_fid: '0',
        scene: 'link',
      },
    });
    const taskId = payload?.data?.task_id;
    if (!taskId) throw Errors.upstream('转存请求未返回 task_id');
    return { taskId };
  }

  /**
   * 轮询转存任务。
   * status: 0 待执行 / 1 执行中 / 2 成功 / 3 失败
   */
  async waitTask({ taskId, timeoutMs = 180000, onProgress = null }) {
    const startedAt = Date.now();
    let retryIndex = 0;

    while (Date.now() - startedAt < timeoutMs) {
      const payload = await this.#request(
        `${this.endpoints.drive}${API_PREFIX}/task?${this.#qs({ task_id: String(taskId), retry_index: String(retryIndex) })}`,
      );
      const status = Number(payload?.data?.status);
      const message = payload?.data?.message || '';

      if (onProgress) onProgress({ status, message });

      if (status === 2) return { ok: true, status, message };
      if (status === 3) return { ok: false, status, message: message || '转存任务失败' };

      retryIndex += 1;
      await delay(1200);
    }

    throw Errors.upstream('转存任务超时未完成', { taskId, timeoutMs });
  }
}

function toCloudFile(item) {
  return {
    fid: String(item.fid),
    name: String(item.file_name || ''),
    isDir: Number(item.file_type) === 0,
    size: Number(item.size) || 0,
    updatedAt: item.updated_at ? new Date(Number(item.updated_at)).toISOString() : null,
    category: item.category || null,
    // 夸克用 file_type 0=目录 1=文件
    raw: undefined,
  };
}

let cached = null;
let cachedKey = '';

export function getQuarkAdapter({ cookie = '', endpoints = null } = {}) {
  const value = String(cookie || '').trim();
  const key = `${value}|${endpoints ? JSON.stringify(endpoints) : ''}`;
  if (cached && cachedKey === key) return cached;
  cached = new QuarkAdapter({ cookie: value, endpoints });
  cachedKey = key;
  return cached;
}

export function resetQuarkAdapter() {
  cached = null;
  cachedKey = '';
}
