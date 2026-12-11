import { PendingCloudAdapter } from './PendingCloudAdapter.js';

/**
 * 115 网盘
 *
 * 说明：115 开放平台需要 App ID + 签名，分享转存走 open API；
 * 网页端 Cookie 方案不稳定。当前只接入凭据管理，文件操作接口尚未实现。
 */
export class Drive115Adapter extends PendingCloudAdapter {
  get provider() {
    return '115';
  }

  get displayName() {
    return '115 网盘';
  }

  get docs() {
    return 'https://www.115.com/';
  }
}
