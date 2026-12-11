import { PendingCloudAdapter } from './PendingCloudAdapter.js';

/**
 * 光鸭云盘
 *
 * 说明：光鸭云盘为第三方网盘，公开接口文档较少，通常需要 Cookie 方案。
 * 当前只接入凭据管理，文件操作接口尚未实现。
 */
export class GuangyaAdapter extends PendingCloudAdapter {
  get provider() {
    return 'guangya';
  }

  get displayName() {
    return '光鸭云盘';
  }

  get docs() {
    return '';
  }
}
