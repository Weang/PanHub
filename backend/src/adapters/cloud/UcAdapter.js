import { PendingCloudAdapter } from './PendingCloudAdapter.js';

/**
 * UC 网盘（UC Drive）
 *
 * 说明：UC 网盘与夸克同源（阿里云盘系），接口形态接近但域名与签名不同。
 * 当前只接入凭据管理，文件操作接口尚未实现，因此所有操作会明确报「暂不支持」。
 * 需要转存时请使用夸克，或在实现接口后打开 capabilities。
 */
export class UcAdapter extends PendingCloudAdapter {
  get provider() {
    return 'uc';
  }

  get displayName() {
    return 'UC 网盘';
  }

  get docs() {
    return 'https://drive.uc.cn/';
  }
}
