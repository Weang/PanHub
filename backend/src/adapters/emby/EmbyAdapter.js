import { MediaServerAdapter } from '../base/MediaServerAdapter.js';

/** Emby Server（官方 4.x API） */
export class EmbyAdapter extends MediaServerAdapter {
  get type() {
    return 'emby';
  }

  authHeaders() {
    return this.apiKey ? { 'X-Emby-Token': this.apiKey } : {};
  }
}
