import { CloudStorageAdapter } from '../base/CloudStorageAdapter.js';
import { requestJson } from '../http.js';
import { Errors } from '../../utils/errors.js';

/**
 * 115 网盘适配器（网页 WebAPI，参考 mediary-scout 的 pan115-cookie-client）。
 *
 * 认证：Cookie 头里的 UID/CID/SEID/KID；文件接口无签名。
 * 注意：115 的「分享转存」只有接收接口（share/receive），没有独立的分享文件预览，
 * 因此 resolveShare/listShare 返回空清单并明确标注，UI 不提供「查看文件」假象。
 */
const API = 'https://webapi.115.com';
const CDN = 'https://115cdn.com/webapi';

export class Drive115Adapter extends CloudStorageAdapter {
  constructor({ credential = '', logger, timeoutMs } = {}) {
    super({ logger, timeoutMs });
    this.credential = String(credential || '').trim();
  }

  get provider() {
    return '115';
  }

  get displayName() {
    return '115 网盘';
  }

  get docs() {
    return 'https://www.115.com/';
  }

  get configured() {
    return Boolean(this.credential);
  }

  get capabilities() {
    return {
      accountInfo: true,
      listDir: true,
      mkdir: true,
      shareResolve: false, // 115 无分享文件列表接口，不伪造预览
      shareSave: true,
      download: false,
      reason: '分享只能直接接收，不支持预览文件清单',
    };
  }

  async #json(url, { method = 'GET', query = null, form = null } = {}) {
    if (!this.configured) throw Errors.validation('尚未配置 115 网盘 Cookie');
    const target = new URL(url);
    for (const [key, value] of Object.entries(query || {})) {
      if (value !== undefined && value !== null) target.searchParams.set(key, String(value));
    }
    const headers = {
      Cookie: this.credential,
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/124 Safari/537.36',
      Referer: 'https://115.com/',
      Accept: 'application/json, text/plain, */*',
    };
    let body;
    if (form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(form).toString();
    }
    const { data } = await requestJson(target.toString(), {
      method,
      headers,
      body,
      timeout: this.timeoutMs,
      logger: this.logger,
    });
    if (data && data.state === false) {
      if (data.errno === 990001) throw Errors.upstreamAuth('115 网盘登录态已失效，请重新获取 Cookie');
      throw Errors.upstream(`115 网盘接口错误：${data.message || data.errno || '未知错误'}`);
    }
    return data;
  }

  async getAccountInfo({ refresh = false } = {}) {
    const data = await this.#json(`${API}/user/space`);
    const size = data?.data || {};
    return {
      nickname: null,
      quotaTotal: Number(size.all_total?.size || 0) || null,
      quotaUsed: Number(size.all_use?.size || 0) || null,
    };
  }

  async listDir({ pdirFid = '0', page = 1, pageSize = 200 } = {}) {
    const data = await this.#json(`${API}/files`, {
      query: {
        aid: 1,
        cid: pdirFid,
        o: 'user_ptime',
        asc: 1,
        offset: (Math.max(page, 1) - 1) * pageSize,
        show_dir: 1,
        limit: pageSize,
        snap: 0,
        natsort: 0,
        format: 'json',
        fc_mix: 0,
      },
    });
    const list = Array.isArray(data?.data) ? data.data : [];
    return {
      items: list.map((item) => ({
        fid: String(item.fid ?? item.cid ?? ''),
        name: item.n || item.name || '',
        isDir: String(item.fc ?? '') === '0' || item.fc === 0,
        size: Number(item.s || item.size || 0),
        path: null,
      })),
      total: list.length,
    };
  }

  async mkdir({ parentFid = '0', name } = {}) {
    if (!name) throw Errors.validation('请提供文件夹名称');
    const data = await this.#json(`${API}/files/add`, {
      method: 'POST',
      form: { pid: parentFid, cname: name },
    });
    const fid = data?.cid;
    if (!fid) throw Errors.upstream('115 网盘创建目录未返回 cid');
    return { fid: String(fid), name };
  }

  async resolveShare() {
    throw Errors.unsupported('115 网盘不提供分享文件预览，无法查看文件清单；可直接转存');
  }

  async listShare() {
    throw Errors.unsupported('115 网盘不提供分享文件预览，无法查看文件清单');
  }

  /** 直接接收分享到目标目录。shareId 即 share_code，passcode 即 receive_code。 */
  async saveShare({ shareId, passcode = '', toPdirFid = '0' } = {}) {
    if (!shareId) throw Errors.validation('缺少 115 分享码');
    const form = { share_code: shareId, cid: toPdirFid };
    if (passcode) form.receive_code = passcode;
    const data = await requestJson(`${CDN}/share/receive`, {
      method: 'POST',
      headers: {
        Cookie: this.credential,
        'User-Agent': 'Mozilla/5.0 AppleWebKit/537.36 Chrome/124 Safari/537.36',
        Referer: `https://115cdn.com/s/${shareId}?password=${passcode}&`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(form).toString(),
      timeout: this.timeoutMs,
      logger: this.logger,
    }).then((result) => result.data);
    if (data && data.state === false) throw Errors.upstream(`115 接收失败：${data.message || data.errno || '未知错误'}`);
    return { ok: true, taskId: null, message: '已接收分享（115 同步完成）' };
  }

  async waitTask({ taskId } = {}) {
    // 115 的分享接收是同步的，没有异步任务
    return { ok: true, taskId, status: 2 };
  }
}
