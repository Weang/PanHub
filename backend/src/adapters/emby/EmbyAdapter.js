import { MediaServerAdapter } from '../base/MediaServerAdapter.js';
import { normalizeEpisode, normalizeMovie, normalizeSeason, normalizeSeries } from '../normalize.js';

/** Emby Server（官方 4.x API） */
export class EmbyAdapter extends MediaServerAdapter {
  get type() {
    return 'emby';
  }

  /** Emby 支持按库批量拉取季/集，比逐剧查询快得多 */
  get capabilities() {
    return { bulkChildSync: true, perSeriesChildren: false };
  }

  authHeaders() {
    return this.apiKey ? { 'X-Emby-Token': this.apiKey } : {};
  }

  normalizeCtx(libraryExternalId) {
    return { serverId: this.id, libraryExternalId };
  }

  /**
   * 分页拉取电影。cursor 是本适配器私有结构 { startIndex }，
   * 按服务端「实际返回条数」推进，避免服务端限制每页条数时漏数据。
   */
  async fetchMoviePage({ libraryExternalId, cursor = null, pageSize = 200 }) {
    const startIndex = cursor?.startIndex ?? 0;
    const result = await this.fetchItemsPage({
      libraryExternalId,
      includeItemTypes: 'Movie',
      startIndex,
      limit: pageSize,
    });
    const nextIndex = startIndex + result.items.length;
    const hasMore = result.items.length > 0 && (result.total === null || nextIndex < result.total);
    return {
      total: result.total,
      items: result.items
        .map((raw) => normalizeMovie(raw, this.normalizeCtx(libraryExternalId)))
        .filter(Boolean),
      nextCursor: hasMore ? { startIndex: nextIndex } : null,
    };
  }

  async fetchSeriesPage({ libraryExternalId, cursor = null, pageSize = 200 }) {
    const startIndex = cursor?.startIndex ?? 0;
    const result = await this.fetchItemsPage({
      libraryExternalId,
      includeItemTypes: 'Series',
      startIndex,
      limit: pageSize,
    });
    const nextIndex = startIndex + result.items.length;
    const hasMore = result.items.length > 0 && (result.total === null || nextIndex < result.total);
    return {
      total: result.total,
      items: result.items
        .map((raw) => normalizeSeries(raw, this.normalizeCtx(libraryExternalId)))
        .filter(Boolean),
      nextCursor: hasMore ? { startIndex: nextIndex } : null,
    };
  }

  async fetchAllSeasons({ libraryExternalId, pageSize = 200, onPage }) {
    return this.fetchAllItems({
      libraryExternalId,
      includeItemTypes: 'Season',
      pageSize,
      onPage: (page) =>
        onPage({
          ...page,
          items: page.items
            .map((raw) => normalizeSeason(raw, this.normalizeCtx(libraryExternalId)))
            .filter(Boolean),
        }),
    });
  }

  async fetchAllEpisodes({ libraryExternalId, pageSize = 200, onPage }) {
    return this.fetchAllItems({
      libraryExternalId,
      includeItemTypes: 'Episode',
      pageSize,
      onPage: (page) =>
        onPage({
          ...page,
          items: page.items
            .map((raw) => normalizeEpisode(raw, this.normalizeCtx(libraryExternalId)))
            .filter(Boolean),
        }),
    });
  }
}
