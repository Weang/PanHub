import { CloudStorageAdapter } from '../base/CloudStorageAdapter.js';
import { requestJson } from '../http.js';
import { Errors } from '../../utils/errors.js';

/**
 * 光鸭云盘适配器（参考 mediary-scout 的 guangya-client）。
 *
 * 凭据：JSON 字符串 { accessToken, deviceId, refreshToken }（设备码登录获得）。
 * 认证头：Authorization: Bearer <accessToken> + Did: <deviceId> + Dt: 4。
 * 响应 { code, msg, data }，msg 为空或 'success' 表示成功；code 110/117/118 表示 token 需刷新。
 */
const AUTH = 'https://account.guangyapan.com';
const API = 'https://api.guangyapan.com';
const CLIENT_ID = 'aMe-8VSlkrbQXpUR';

function parseCredential(raw) {
  const text = String(raw || '').trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {
    // 兼容只填了 token 的情况
  }
  return { accessToken: text };
}

export class GuangyaAdapter extends CloudStorageAdapter {
  constructor({ credential = '', logger, timeoutMs } = {}) {
    super({ logger, timeoutMs });
    this.auth = parseCredential(credential);
  }

  get provider() {
    return 'guangya';
  }

  get displayName() {
    return '光鸭云盘';
  }

  get docs() {
    return '';
  }

  get configured() {
    return Boolean(this.auth.accessToken);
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

  async #json(path, { method = 'POST', body = null, base = API } = {}) {
    if (!this.configured) throw Errors.validation('尚未配置光鸭云盘凭据');
    const headers = {
      Authorization: `Bearer ${this.auth.accessToken}`,
      Did: this.auth.deviceId || '',
      Dt: '4',
      'User-Agent': 'Mozilla/5.0 AppleWebKit/537.36 Chrome/124 Safari/537.36',
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    const { data } = await requestJson(`${base}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      timeout: this.timeoutMs,
      logger: this.logger,
    });
    if (data?.code === 110 || data?.code === 117 || data?.code === 118) {
      throw Errors.upstreamAuth('光鸭云盘 token 已失效，请重新设备码登录');
    }
    if (data && data.code !== undefined && data.code !== 0) {
      throw Errors.upstream(`光鸭云盘接口错误：${data.msg || data.code}`);
    }
    return data?.data ?? data;
  }

  async getAccountInfo() {
    const [me, assets] = await Promise.all([
      this.#json('/v1/user/me', { method: 'GET', base: AUTH }),
      this.#json('/assets/v1/get_assets', { body: {} }),
    ]);
    return {
      nickname: me?.nickname || me?.sub || null,
      quotaTotal: Number(assets?.totalSpaceSize || 0) || null,
      quotaUsed: Number(assets?.usedSpaceSize || 0) || null,
    };
  }

  async listDir({ pdirFid = '0', page = 1, pageSize = 100 } = {}) {
    const data = await this.#json('/userres/v1/file/get_file_list', {
      body: { parentId: pdirFid, page, pageSize, orderBy: 3, sortType: 1, fileTypes: [] },
    });
    const list = data?.list || [];
    return {
      items: list.map((item) => ({
        fid: String(item.fileId),
        name: item.fileName || '',
        isDir: Number(item.resType) === 1 || item.resType === 'dir',
        size: Number(item.fileSize || 0),
        path: null,
      })),
      total: list.length,
    };
  }

  async mkdir({ parentFid = '0', name } = {}) {
    if (!name) throw Errors.validation('请提供文件夹名称');
    const data = await this.#json('/nd.bizuserres.s/v1/file/create_dir', {
      body: { parentId: parentFid, dirName: name },
    });
    const fid = data?.fileId;
    if (!fid) throw Errors.upstream('光鸭云盘创建目录未返回 fileId');
    return { fid: String(fid), name };
  }

  async resolveShare({ shareId, passcode = '' } = {}) {
    const access = await this.#json('/userres/v1/get_share_access_token', {
      body: { shareId, code: passcode },
    });
    const token = access?.accessToken;
    if (!token) throw Errors.upstream('光鸭分享提取失败：未取得 accessToken');
    const data = await this.#json('/userres/v1/get_share_page_files_list', {
      body: { pageSize: 100, accessToken: token, orderBy: 0, sortType: 0, parentId: '', cursor: 0 },
    });
    return {
      shareId,
      stoken: token,
      title: null,
      fileCount: (data?.list || []).length,
      topFiles: (data?.list || []).map((item) => ({
        fid: String(item.fileId),
        name: item.fileName || '',
        isDir: Number(item.resType) === 1,
        size: Number(item.fileSize || 0),
      })),
    };
  }

  async saveShare({ stoken, fids = [], toPdirFid = '0' } = {}) {
    if (!stoken) throw Errors.validation('缺少分享 accessToken');
    if (!fids.length) throw Errors.validation('请先解析分享并选择文件');
    const data = await this.#json('/userres/v1/restore_share', {
      body: { accessToken: stoken, fileIds: fids.map(String), parentId: toPdirFid },
    });
    return { ok: true, taskId: data?.taskId ? String(data.taskId) : null };
  }

  async waitTask({ taskId, timeoutMs = 120000 } = {}) {
    if (!taskId) return { ok: true, status: 2 };
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const data = await this.#json('/userres/v1/get_task_status', { body: { taskId } });
      const status = Number(data?.status);
      if (status === 2) return { ok: true, status };
      if (status === 3 || status === 4) return { ok: false, status, message: '转存任务失败' };
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    return { ok: false, status: 1, message: '转存任务超时' };
  }
}
