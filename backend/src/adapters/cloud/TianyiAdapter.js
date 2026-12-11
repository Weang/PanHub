import { PendingCloudAdapter } from './PendingCloudAdapter.js';

/**
 * 天翼云盘（189 Cloud）
 *
 * 说明：天翼云盘开放平台需要 App Key/Secret + 会话，分享转存接口有独立签名。
 * 当前只接入凭据管理，文件操作接口尚未实现。
 */
export class TianyiAdapter extends PendingCloudAdapter {
  get provider() {
    return 'tianyi';
  }

  get displayName() {
    return '天翼云盘';
  }

  get docs() {
    return 'https://cloud.189.cn/';
  }
}
