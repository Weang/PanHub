import { QuarkAdapter } from '../quark/QuarkAdapter.js';

/**
 * UC 网盘适配器。
 *
 * UC 与夸克同属阿里云盘系，接口形态、响应结构与错误码完全一致，
 * 差异仅在域名 / query / UA / Referer，由 QuarkAdapter 的 family profile 注入。
 * 因此直接继承并复用全部文件与分享转存方法，不复制实现。
 *
 * 分享链接形如 https://drive.uc.cn/s/<pwd_id>，解析出的 pwd_id 与夸克通用。
 */
export class UcAdapter extends QuarkAdapter {
  constructor({ credential = '', cookie = '', ...options } = {}) {
    super({ ...options, cookie: cookie || credential, profile: 'uc' });
  }

  get docs() {
    return 'https://drive.uc.cn/';
  }
}
