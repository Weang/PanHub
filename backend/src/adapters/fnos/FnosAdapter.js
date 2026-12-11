import { MediaServerAdapter } from '../base/MediaServerAdapter.js';
import { requestJson } from '../http.js';
import { Errors } from '../../utils/errors.js';

const AUTH_STYLES = [
  { id: 'x-emby-token', headers: (key) => ({ 'X-Emby-Token': key }) },
  { id: 'bearer', headers: (key) => ({ Authorization: `Bearer ${key}` }) },
  { id: 'media-browser', headers: (key) => ({ Authorization: `MediaBrowser Token="${key}"` }) },
];

/**
 * 飞牛影视（fnOS 影视应用）
 *
 * 重要：飞牛影视的接口没有公开文档，不能假设其完全兼容 Emby。
 * 本适配器只做「兼容性探测」——逐个尝试 Emby 兼容路径与多种认证方式，
 * 把探测结果（哪些端点/认证可用）如实返回给前端，由用户判断是否可用。
 * 探测失败时明确报错，不做任何伪造成成功的降级。
 */
export class FnosAdapter extends MediaServerAdapter {
  constructor(options) {
    super(options);
    this._authStyle = null;
    this.compatReport = null;
  }

  get type() {
    return 'fnos';
  }

  authHeaders() {
    if (!this.apiKey) return {};
    const style = AUTH_STYLES.find((item) => item.id === this._authStyle);
    if (style) return style.headers(this.apiKey);
    return { 'X-Emby-Token': this.apiKey };
  }

  /**
   * 探测飞牛影视是否提供 Emby 兼容接口
   * @returns {Promise<{ok:boolean, verified:boolean, mode:string, endpoints:Array, warnings:string[]}>}
   */
  async probeCompatibility() {
    if (this.compatReport) return this.compatReport;
    const url = new URL(this.rootUrl);
    const origin = url.origin;
    const bases = this.candidateBases();
    const endpoints = [];
    const warnings = [
      '飞牛影视未公开 API 文档，本适配器按 Emby 兼容接口进行探测，结果未经验证。',
      '若探测失败，请在「系统设置 → 日志」中查看探测细节，或在飞牛影视开启 API 后重试。',
    ];

    let workingBase = null;
    let workingStyle = null;

    outer: for (const candidate of bases) {
      const base = `${origin}${candidate}`;
      for (const style of AUTH_STYLES) {
        try {
          const { data, response } = await requestJson(`${base}/System/Info/Public`, {
            timeout: Math.min(this.timeoutMs, 8000),
            retries: 0,
            headers: { Accept: 'application/json', ...style.headers(this.apiKey) },
            logger: this.logger,
          });
          const looksValid = Boolean(data && (data.ServerName || data.Version || data.Id));
          endpoints.push({
            path: `${candidate || '/'}/System/Info/Public`,
            authStyle: style.id,
            status: response.status,
            ok: looksValid,
            note: looksValid ? '返回媒体服务器信息' : '响应不是媒体服务器信息',
          });
          if (looksValid) {
            workingBase = base;
            workingStyle = style.id;
            this.apiBasePath = candidate || '';
            this._apiBase = base;
            break outer;
          }
        } catch (error) {
          endpoints.push({
            path: `${candidate || '/'}/System/Info/Public`,
            authStyle: style.id,
            status: error.status || null,
            ok: false,
            note: error.message,
          });
        }
      }
    }

    const report = {
      ok: Boolean(workingBase),
      verified: false,
      mode: 'emby-compatible',
      apiBasePath: this.apiBasePath || '',
      authStyle: workingStyle,
      endpoints,
      warnings,
      checkedAt: new Date().toISOString(),
    };

    if (workingBase) {
      this._authStyle = workingStyle;
      // 继续探测用户与媒体库，确认不只能读公开信息
      try {
        const users = await this.json('/Users');
        report.endpoints.push({
          path: '/Users',
          authStyle: workingStyle,
          ok: Array.isArray(users) && users.length > 0,
          note: Array.isArray(users) ? `返回 ${users.length} 个用户` : '响应格式异常',
        });
        if (!Array.isArray(users) || !users.length) {
          report.ok = false;
          warnings.push('/Users 未返回可用用户，无法读取媒体库。');
        }
      } catch (error) {
        report.ok = false;
        report.endpoints.push({ path: '/Users', authStyle: workingStyle, ok: false, note: error.message });
        warnings.push(`读取用户失败：${error.message}`);
      }
    } else {
      warnings.push('全部探测组合均失败：该地址/端口上没有发现 Emby 兼容接口。');
    }

    this.compatReport = report;
    if (!report.ok) this._apiBase = null;
    return report;
  }

  async testConnection(options = {}) {
    const report = await this.probeCompatibility();
    if (!report.ok) {
      throw Errors.upstream('飞牛影视兼容性探测失败，无法确认接口可用', { compatibility: report });
    }
    const result = await super.testConnection(options);
    return { ...result, compatibility: report, warnings: [...(result.warnings || []), ...report.warnings] };
  }
}
