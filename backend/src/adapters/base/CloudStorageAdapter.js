/**
 * 网盘适配器基类：所有网盘操作统一走 CloudStorage 接口。
 * 业务层只依赖这些方法，不直接拼各网盘的 URL。
 */
import { listDirAll } from '../../utils/cloudListing.js';

export class CloudStorageAdapter {
  constructor({ logger, timeoutMs = 25000 } = {}) {
    this.logger = logger;
    this.timeoutMs = timeoutMs;
  }

  /** 网盘类型标识，如 quark */
  get provider() {
    return 'unknown';
  }

  /** 是否已配置可用凭据 */
  get configured() {
    return false;
  }

  /* eslint-disable no-unused-vars */
  async getAccountInfo() {
    throw new Error('未实现：getAccountInfo');
  }

  async listDir({ pdirFid = '0', page = 1, pageSize = 50 } = {}) {
    throw new Error('未实现：listDir');
  }

  async walk({ rootFid = '0', maxDepth = 6, onPage = null } = {}) {
    throw new Error('未实现：walk');
  }

  async mkdir({ parentFid = '0', name }) {
    throw new Error('未实现：mkdir');
  }

  async resolveShare({ shareId, passcode = '' }) {
    throw new Error('未实现：resolveShare');
  }

  async listShare({ shareId, stoken, pdirFid = '0', page = 1, pageSize = 100 }) {
    throw new Error('未实现：listShare');
  }

  async saveShare({ shareId, stoken, fids, fidTokens, toPdirFid = '0' }) {
    throw new Error('未实现：saveShare');
  }

  async waitTask({ taskId, timeoutMs = 120000 }) {
    throw new Error('未实现：waitTask');
  }

  async rename({ fid, name }) {
    throw new Error('未实现：rename');
  }

  async move({ fids, toPdirFid }) {
    throw new Error('未实现：move');
  }

  async remove({ fids }) {
    throw new Error('未实现：remove');
  }

  async getDownloadUrl({ fids }) {
    throw new Error('未实现：getDownloadUrl');
  }
  /* eslint-enable no-unused-vars */
}

/**
 * 按「/A/B/C」这样的路径逐级创建目录，返回末级 fid。
 * 已存在同名目录时复用，避免产生重复目录。
 */
export async function ensureCloudPath(adapter, segments = [], { startFid = '0' } = {}) {
  let currentFid = startFid;
  for (const raw of segments) {
    const name = String(raw || '').trim();
    if (!name) continue;
    const listing = await listDirAll(adapter, currentFid);
    const existing = listing.items.find((item) => item.isDir && item.name === name);
    if (existing) {
      currentFid = existing.fid;
      continue;
    }
    const created = await adapter.mkdir({ parentFid: currentFid, name });
    currentFid = created.fid;
  }
  return currentFid;
}
