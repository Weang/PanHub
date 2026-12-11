import { CloudStorageAdapter } from '../base/CloudStorageAdapter.js';
import { requestJson } from '../http.js';
import { Errors } from '../../utils/errors.js';

/**
 * 123 网盘适配器（参考 mediary-scout 的 pan123-client）。
 *
 * 凭据是 Bearer token（不是 Cookie），存在 credential 里；
 * 每个请求需要 signPath：把 { k: 时间戳, v: `<ts>-<随机>-<dataSign>` } 注入 query。
 * 分享转存：share/get 列分享文件 → file/copy/async 异步复制（无任务轮询，靠重列目录验证）。
 */
const API = 'https://yun.123pan.com/b/api';

/** 精简 CRC32（123 网盘的 sign 用） */
function crc32(text) {
  let table = crc32.table;
  if (!table) {
    table = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
      let c = i;
      for (let j = 0; j < 8; j += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[i] = c >>> 0;
    }
    crc32.table = table;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < text.length; i += 1) crc = table[(crc ^ text.charCodeAt(i)) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export class Drive123Adapter extends CloudStorageAdapter {
  constructor({ credential = '', logger, timeoutMs } = {}) {
    super({ logger, timeoutMs });
    this.token = String(credential || '').trim();
  }

  get provider() {
    return '123';
  }

  get displayName() {
    return '123 网盘';
  }

  get docs() {
    return 'https://www.123pan.com/';
  }

  get configured() {
    return Boolean(this.token);
  }

  get capabilities() {
    return {
      accountInfo: true,
      listDir: true,
      mkdir: true,
      shareResolve: true,
      shareSave: true,
      download: false,
    };
  }

  async #json(path, { method = 'GET', query = null, body = null } = {}) {
    if (!this.configured) throw Errors.validation('尚未配置 123 网盘 token');
    const ts = Date.now();
    const dataSign = crc32(body ? JSON.stringify(body) : '').toString(16);
    const timeSign = `${ts}-${Math.floor(Math.random() * 1000)}-${dataSign}`;
    const target = new URL(`${API}${path}`);
    for (const [key, value] of Object.entries(query || {})) {
      if (value !== undefined && value !== null) target.searchParams.set(key, String(value));
    }
    target.searchParams.set('timeSign', String(ts));
    target.searchParams.set('k', timeSign);

    const headers = {
      authorization: `Bearer ${this.token}`,
      platform: 'web',
      'app-version': '3',
      'User-Agent': 'Mozilla/5.0 AppleWebKit/537.36 Chrome/124 Safari/537.36',
      Referer: 'https://www.123pan.com/',
      Accept: 'application/json, text/plain, */*',
    };
    if (body) headers['Content-Type'] = 'application/json';
    const { data } = await requestJson(target.toString(), {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      timeout: this.timeoutMs,
      logger: this.logger,
    });
    if (data?.code === 401 || data?.code === 20101) {
      throw Errors.upstreamAuth('123 网盘 token 已失效，请重新扫码登录');
    }
    if (data && data.code !== 0) throw Errors.upstream(`123 网盘接口错误：${data.message || data.code}`);
    return data?.data ?? data;
  }

  async getAccountInfo() {
    const data = await this.#json('/user/info');
    return {
      nickname: data?.nickname || data?.userName || null,
      quotaTotal: Number(data?.SpacePermanent || 0) || null,
      quotaUsed: Number(data?.SpaceUsed || 0) || null,
    };
  }

  async listDir({ pdirFid = '0', page = 1, pageSize = 100 } = {}) {
    const data = await this.#json('/file/list/new', {
      query: {
        driveId: 0,
        limit: pageSize,
        next: Math.max(page, 1) - 1,
        orderBy: 'file_id',
        orderDirection: 'desc',
        parentFileId: pdirFid,
        trashed: false,
        Page: Math.max(page, 1),
      },
    });
    const list = data?.InfoList || [];
    return {
      items: list.map((item) => ({
        fid: String(item.FileId),
        name: item.FileName || '',
        isDir: Number(item.Type) === 1,
        size: Number(item.Size || 0),
        path: null,
      })),
      total: list.length,
      nextCursor: data?.Next,
    };
  }

  async mkdir({ parentFid = '0', name } = {}) {
    if (!name) throw Errors.validation('请提供文件夹名称');
    const data = await this.#json('/file/upload_request', {
      method: 'POST',
      body: { driveId: 0, etag: '', fileName: name, parentFileId: Number(parentFid) || 0, size: 0, type: 1 },
    });
    const fid = data?.Info?.FileId;
    if (!fid) throw Errors.upstream('123 网盘创建目录未返回 FileId');
    return { fid: String(fid), name };
  }

  async resolveShare({ shareId, passcode = '' } = {}) {
    const data = await this.#json('/share/get', {
      query: {
        ShareKey: shareId,
        SharePwd: passcode,
        parentFileId: 0,
        Page: 1,
        limit: 100,
        next: 0,
        orderBy: 'file_name',
        orderDirection: 'asc',
        event: 'homeListFile',
      },
    });
    return {
      shareId,
      stoken: null,
      title: null,
      fileCount: (data?.InfoList || []).length,
      topFiles: (data?.InfoList || []).map((item) => ({
        fid: String(item.FileId),
        name: item.FileName || '',
        isDir: Number(item.Type) === 1,
        size: Number(item.Size || 0),
        etag: item.Etag || '',
        parentFileId: item.ParentFileId ?? 0,
      })),
    };
  }

  async saveShare({ shareId, passcode = '', fids = [], fidTokens = [], toPdirFid = '0', files = [] } = {}) {
    const fileList = (files.length ? files : fids.map((fid) => ({ FileId: fid }))).map((item) => ({
      file_id: item.FileId ?? item.fid,
      file_name: item.FileName ?? item.name ?? '',
      etag: item.Etag ?? item.etag ?? '',
      size: Number(item.Size ?? item.size ?? 0),
      parent_file_id: item.ParentFileId ?? item.parentFileId ?? 0,
      drive_id: 0,
      type: Number(item.Type ?? item.type ?? 0),
    }));
    if (fileList.some((item) => !item.size && item.type !== 1)) {
      throw Errors.validation('123 网盘转存要求每个文件带 size，信息不足');
    }
    await this.#json('/file/copy/async', {
      method: 'POST',
      body: {
        share_key: shareId,
        share_pwd: passcode,
        current_level: 1,
        event: 'transfer',
        file_list: fileList,
      },
    });
    return { ok: true, taskId: null, message: '已提交转存（123 无任务轮询，稍后可在目录核对）' };
  }

  async waitTask({ taskId } = {}) {
    return { ok: true, taskId, status: 2 };
  }
}
