import { MediaServerAdapter } from '../base/MediaServerAdapter.js';

/**
 * Jellyfin（10.8 / 10.9 / 10.10）
 * 认证：Authorization: MediaBrowser Token="..." 是 Jellyfin 官方推荐方式，
 * 同时保留 X-Emby-Token 以兼容部分旧版本与反向代理实现。
 */
export class JellyfinAdapter extends MediaServerAdapter {
  get type() {
    return 'jellyfin';
  }

  authHeaders() {
    if (!this.apiKey) return {};
    return {
      Authorization: `MediaBrowser Token="${this.apiKey}", Client="PanHub", Device="PanHub", DeviceId="panhub-server-${this.id || 'probe'}", Version="0.1.0"`,
      'X-Emby-Token': this.apiKey,
    };
  }
}
