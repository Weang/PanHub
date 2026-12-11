import { CloudStorageAdapter } from '../base/CloudStorageAdapter.js';
import { request } from '../http.js';
import { Errors } from '../../utils/errors.js';

/**
 * 天翼云盘适配器（参考 mediary-scout 的 tianyi-client）。
 *
 * 凭据：JSON 字符串 { sessionKey, accessToken, loginName }（扫码登录获得）。
 * 所有 web 接口的 sessionKey / noCach 必须放 query（放 body 会被拒）。
 * 注意：18 位 int64 id 在 JSON.parse 后会丢精度，这里在解析前替换为字符串。
 */
const API = 'https://cloud.189.cn';

function parseCredential(raw) {
  const text = String(raw || '').trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {
    // 兼容只填了 sessionKey 的情况
  }
  return { sessionKey: text };
}

/** 把 JSON 文本里大整数变成字符串，避免 18 位 id 精度丢失 */
function parseBigIntSafe(text) {
  return JSON.parse(String(text || '{}').replace(/("[\w]*"?\s*:\s*)(\d{16,})(\s*[,}])/g, '$1"$2"$3'));
}

export class TianyiAdapter extends CloudStorageAdapter {
  constructor({ credential = '', logger, timeoutMs } = {}) {
    super({ logger, timeoutMs });
    this.auth = parseCredential(credential);
  }

  get provider() {
    return 'tianyi';
  }

  get displayName() {
    return '天翼云盘';
  }

  get docs() {
    return 'https://cloud.189.cn/';
  }

  get configured() {
    return Boolean(this.auth.sessionKey || this.auth.accessToken);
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

  async #json(path, { method = 'GET', query = null, form = null, body = null } = {}) {
    if (!this.configured) throw Errors.validation('尚未配置天翼云盘凭据');
    const target = new URL(`${API}${path}`);
    for (const [key, value] of Object.entries(query || {})) {
      if (value !== undefined && value !== null) target.searchParams.set(key, String(value));
    }
    if (this.auth.sessionKey) target.searchParams.set('sessionKey', this.auth.sessionKey);
    target.searchParams.set('noCach', String(Math.random()).slice(2));

    const headers = {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/124 Safari/537.36',
      Accept: 'application/json, text/plain, */*',
      Referer: 'https://cloud.189.cn/web/main/',
    };
    let payload;
    if (form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      for (const [key, value] of Object.entries(form)) target.searchParams.set(key, String(value));
    } else if (body) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const { text } = await request(target.toString(), {
      method,
      headers,
      body: payload,
      timeout: this.timeoutMs,
      logger: this.logger,
    }).catch((error) => {
      if (error?.status === 401) throw Errors.upstreamAuth('天翼云盘 sessionKey 已失效，请重新扫码登录');
      throw error;
    });
    const data = parseBigIntSafe(text);
    if (data?.res_code !== undefined && data.res_code !== 0) {
      throw Errors.upstream(`天翼云盘接口错误：${data.res_message || data.res_code}`);
    }
    return data;
  }

  async getAccountInfo() {
    const data = await this.#json('/api/open/user/getUserInfo.action');
    return {
      nickname: this.auth.loginName || data?.nickname || null,
      quotaTotal: Number(data?.capacity || 0) || null,
      quotaUsed: Math.max(0, Number(data?.capacity || 0) - Number(data?.available || 0)) || null,
    };
  }

  async listDir({ pdirFid = '-11', page = 1, pageSize = 100 } = {}) {
    const data = await this.#json('/api/open/file/listFiles.action', {
      query: {
        folderId: pdirFid,
        mediaType: 0,
        orderBy: 'lastOpTime',
        descending: 'true',
        pageNum: page,
        pageSize,
        iconOption: 0,
      },
    });
    const ao = data?.data?.fileListAO || {};
    const folders = ao.folderList || [];
    const files = ao.fileList || [];
    return {
      items: [
        ...folders.map((item) => ({
          fid: String(item.id), name: item.name || '', isDir: true, size: 0, path: null,
        })),
        ...files.map((item) => ({
          fid: String(item.id), name: item.name || '', isDir: false, size: Number(item.size || 0), path: null,
        })),
      ],
      total: folders.length + files.length,
    };
  }

  async mkdir({ parentFid = '-11', name } = {}) {
    if (!name) throw Errors.validation('请提供文件夹名称');
    const data = await this.#json('/api/open/file/createFolder.action', {
      method: 'POST',
      form: { parentId: parentFid, folderName: name },
    });
    const fid = data?.id ?? data?.fileId;
    if (!fid) throw Errors.upstream('天翼云盘创建目录未返回 id');
    return { fid: String(fid), name };
  }

  async resolveShare({ shareId, passcode = '' } = {}) {
    const info = await this.#json('/api/open/share/getShareInfoByCodeV2.action', {
      query: { shareCode: shareId },
    });
    const share = info?.data || {};
    const data = await this.#json('/api/open/share/listShareDir.action', {
      query: {
        shareId: share.shareId,
        fileId: share.fileId,
        isFolder: 'true',
        shareMode: share.shareMode,
        accessCode: passcode,
      },
    });
    const ao = data?.data?.fileListAO || {};
    const list = [...(ao.folderList || []), ...(ao.fileList || [])];
    return {
      shareId: String(share.shareId || shareId),
      stoken: null,
      title: share.shareName || null,
      fileCount: list.length,
      topFiles: list.map((item) => ({
        fid: String(item.id),
        name: item.name || '',
        isDir: Boolean(item.isFolder),
        size: Number(item.size || 0),
        md5: item.md5 || null,
      })),
      shareMode: share.shareMode,
    };
  }

  async saveShare({ shareId, fids = [], toPdirFid = '-11', files = [] } = {}) {
    if (!shareId) throw Errors.validation('缺少天翼 shareId');
    const infos = (files.length ? files : fids.map((fid) => ({ fid }))).map((item) => ({
      fileId: String(item.fid),
      fileName: item.name || '',
      isFolder: item.isDir ? 1 : 0,
      ...(item.md5 ? { md5: item.md5 } : {}),
    }));
    const data = await this.#json('/api/open/batch/createBatchTask.action', {
      method: 'POST',
      body: {
        type: 'SHARE_SAVE',
        taskInfos: JSON.stringify(infos),
        targetFolderId: String(toPdirFid),
        shareId: String(shareId),
      },
    });
    return { ok: true, taskId: String(data?.taskId || '') || null };
  }

  async waitTask({ taskId, timeoutMs = 120000 } = {}) {
    if (!taskId) return { ok: true, status: 4 };
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const data = await this.#json('/api/open/batch/checkBatchTask.action', {
        method: 'POST',
        body: { type: 'SHARE_SAVE', taskId: String(taskId) },
      });
      const status = Number(data?.taskStatus);
      if (status === 4) {
        if (Number(data?.failedCount || 0) > 0) {
          return { ok: false, status, message: `转存完成但有 ${data.failedCount} 个文件失败（可能被和谐）` };
        }
        return { ok: true, status };
      }
      if (status === 2) {
        // 冲突：自动选择覆盖/保留一份（dealWay:1），避免卡住
        await this.#json('/api/open/batch/manageBatchTask.action', {
          method: 'POST',
          body: { type: 'SHARE_SAVE', taskId: String(taskId), dealWay: 1 },
        });
      }
      if ([1, 2, 3].includes(status)) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        continue;
      }
      return { ok: false, status, message: '转存任务失败' };
    }
    return { ok: false, status: 1, message: '转存任务超时' };
  }
}
