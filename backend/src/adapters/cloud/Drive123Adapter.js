import { PendingCloudAdapter } from './PendingCloudAdapter.js';

/**
 * 123 网盘
 *
 * 说明：123 网盘有开放平台，鉴权走 access_token + 签名。
 * 当前只接入凭据管理，文件操作接口尚未实现。
 */
export class Drive123Adapter extends PendingCloudAdapter {
  get provider() {
    return '123';
  }

  get displayName() {
    return '123 网盘';
  }

  get docs() {
    return 'https://www.123pan.com/';
  }
}
