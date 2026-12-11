import { CloudStorageAdapter } from '../base/CloudStorageAdapter.js';
import { Errors } from '../../utils/errors.js';

/**
 * 尚未接入接口的网盘适配器基类。
 *
 * 设计原则（重要）：
 * - 只声明「支持什么 / 不支持什么」，任何未实现的方法都必须明确抛错，
 *   绝不返回假数据或伪造成功，避免上层误以为转存成功。
 * - `configured` 只看凭据有没有填，不代表接口可用；
 *   接口可用性由 `capabilities` 表达，前端据此禁用对应入口。
 */
export class PendingCloudAdapter extends CloudStorageAdapter {
  constructor({ credential = '', credentialKind = 'cookie', logger, timeoutMs } = {}) {
    super({ logger, timeoutMs });
    this.credential = String(credential || '').trim();
    this.credentialKind = credentialKind;
  }

  get capabilities() {
    return {
      accountInfo: false,
      listDir: false,
      mkdir: false,
      shareResolve: false,
      shareSave: false,
      download: false,
      reason: `${this.displayName} 接口尚未接入`,
    };
  }

  get configured() {
    return this.credential.length > 0;
  }

  #unsupported(action) {
    throw Errors.unsupported(`${this.displayName} 暂不支持${action}：接口尚未接入，不会伪造成功`);
  }

  async getAccountInfo() {
    this.#unsupported('读取账号信息');
  }

  async listDir() {
    this.#unsupported('浏览目录');
  }

  async mkdir() {
    this.#unsupported('创建目录');
  }

  async resolveShare() {
    this.#unsupported('解析分享链接');
  }

  async listShare() {
    this.#unsupported('读取分享内容');
  }

  async saveShare() {
    this.#unsupported('转存分享文件');
  }

  async waitTask() {
    this.#unsupported('等待转存任务');
  }

  async rename() {
    this.#unsupported('重命名');
  }

  async move() {
    this.#unsupported('移动文件');
  }

  async remove() {
    this.#unsupported('删除文件');
  }

  async getDownloadUrl() {
    this.#unsupported('获取下载地址');
  }
}
