/** Emby / Jellyfin 原始响应 → PanHub 统一数据结构 */

export function ticksToMinutes(ticks) {
  if (!ticks || !Number.isFinite(Number(ticks))) return null;
  return Math.round(Number(ticks) / 600000000);
}

export function yearOf(raw) {
  if (raw?.ProductionYear) return Number(raw.ProductionYear);
  const date = raw?.PremiereDate || raw?.DateCreated;
  if (date) {
    const year = new Date(date).getFullYear();
    if (Number.isFinite(year)) return year;
  }
  return null;
}

export function pickResolution(width, height) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  const longEdge = Math.max(w, h);
  if (!longEdge) return null;
  if (longEdge >= 3400) return '4K';
  if (longEdge >= 1800) return '1080P';
  if (longEdge >= 1200) return '720P';
  if (longEdge >= 700) return '480P';
  return 'SD';
}

/** 归一化标题用于跨服务器去重：去标点、去多余空格、转小写 */
export function normalizeTitle(title) {
  return String(title || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, ' ')
    .replace(/[·:：\-—_.,，。!！?？'"“”‘’()（）\[\]【】]/g, '')
    .trim();
}

export function buildMatchKey(title, year) {
  const base = normalizeTitle(title);
  return year ? `${base}|${year}` : base;
}

export function providerIds(raw) {
  const ids = raw?.ProviderIds || {};
  const pick = (key) => {
    const value = ids[key];
    return value ? String(value) : null;
  };
  return { tmdb: pick('Tmdb'), imdb: pick('Imdb'), tvdb: pick('Tvdb') };
}

export function imageTag(raw, type = 'Primary') {
  const tags = raw?.ImageTags || {};
  if (type === 'Primary') return tags.Primary || tags.Thumb || null;
  if (type === 'Backdrop') {
    if (Array.isArray(raw?.BackdropImageTags) && raw.BackdropImageTags[0]) return raw.BackdropImageTags[0];
    return tags.Backdrop || null;
  }
  return tags[type] || null;
}

/** 由后端代理图片，避免把 API Key 暴露到浏览器 */
export function imageProxyPath(serverId, itemId, { type = 'Primary', tag, maxHeight } = {}) {
  if (!serverId || !itemId) return null;
  const params = new URLSearchParams({ type });
  if (tag) params.set('tag', tag);
  if (maxHeight) params.set('maxHeight', String(maxHeight));
  return `/api/images/${serverId}/${encodeURIComponent(itemId)}?${params.toString()}`;
}

function mediaSource(raw) {
  return raw?.MediaSources?.[0] || null;
}

function videoStream(raw) {
  const streams = mediaSource(raw)?.MediaStreams || [];
  return streams.find((stream) => stream?.Type === 'Video') || null;
}

function audioStream(raw) {
  const streams = mediaSource(raw)?.MediaStreams || [];
  const audio = streams.filter((stream) => stream?.Type === 'Audio');
  if (!audio.length) return null;
  const preferred = audio.find((stream) => /truehd|dts|ac3|eac3|flac/i.test(stream.Codec || ''));
  return preferred || audio[0];
}

export function fileInfo(raw) {
  const source = mediaSource(raw);
  const video = videoStream(raw);
  const audio = audioStream(raw);
  const width = video?.Width || null;
  const height = video?.Height || null;
  const path = raw?.Path || source?.Path || null;
  const container =
    source?.Container ||
    (path && path.includes('.') ? path.split('.').pop().toLowerCase() : null);
  return {
    path,
    sizeBytes: Number(source?.Size) || null,
    container,
    videoCodec: video?.Codec || null,
    audioCodec: audio?.Codec || null,
    width,
    height,
    resolution: pickResolution(width, height),
    addedAt: raw?.DateCreated || null,
  };
}

function baseFields(raw, ctx) {
  const ids = providerIds(raw);
  const year = yearOf(raw);
  return {
    externalId: String(raw.Id),
    libraryExternalId: ctx.libraryExternalId || null,
    title: raw.Name || '未命名',
    originalTitle: raw.OriginalTitle || null,
    year,
    overview: raw.Overview || null,
    rating: Number.isFinite(raw.CommunityRating) ? raw.CommunityRating : null,
    genres: Array.isArray(raw.Genres) && raw.Genres.length ? raw.Genres : [],
    tmdbId: ids.tmdb,
    imdbId: ids.imdb,
    tvdbId: ids.tvdb,
    matchKey: buildMatchKey(raw.Name, year),
    posterUrl: imageProxyPath(ctx.serverId, raw.Id, { type: 'Primary', tag: imageTag(raw, 'Primary'), maxHeight: 480 }),
    backdropUrl: imageProxyPath(ctx.serverId, raw.Id, { type: 'Backdrop', tag: imageTag(raw, 'Backdrop'), maxHeight: 720 }),
  };
}

export function normalizeMovie(raw, ctx) {
  const base = baseFields(raw, ctx);
  return {
    kind: 'movie',
    ...base,
    runtimeMinutes: ticksToMinutes(raw.RunTimeTicks),
    file: fileInfo(raw),
  };
}

export function normalizeSeries(raw, ctx) {
  const base = baseFields(raw, ctx);
  return {
    kind: 'series',
    ...base,
    runtimeMinutes: ticksToMinutes(raw.RunTimeTicks),
    // Emby 的统计字段，仅作参考，真实集数由同步到的 episode 决定
    providerRecursiveItemCount: Number.isFinite(raw.RecursiveItemCount) ? raw.RecursiveItemCount : null,
  };
}

export function normalizeSeason(raw, ctx) {
  return {
    kind: 'season',
    externalId: String(raw.Id),
    seriesExternalId: raw.SeriesId ? String(raw.SeriesId) : raw.ParentId ? String(raw.ParentId) : null,
    seasonNumber: Number.isFinite(raw.IndexNumber) ? raw.IndexNumber : 0,
    title: raw.Name || null,
    airDate: raw.PremiereDate || null,
    episodeCount: Number.isFinite(raw.ChildCount) ? raw.ChildCount : null,
    posterUrl: imageProxyPath(ctx.serverId, raw.Id, { type: 'Primary', tag: imageTag(raw, 'Primary'), maxHeight: 400 }),
  };
}

export function normalizeEpisode(raw, ctx) {
  const info = fileInfo(raw);
  return {
    kind: 'episode',
    externalId: String(raw.Id),
    seriesExternalId: raw.SeriesId ? String(raw.SeriesId) : null,
    seasonNumber: Number.isFinite(raw.ParentIndexNumber) ? raw.ParentIndexNumber : 0,
    episodeNumber: Number.isFinite(raw.IndexNumber) ? raw.IndexNumber : 0,
    title: raw.Name || null,
    overview: raw.Overview || null,
    airDate: raw.PremiereDate || null,
    runtimeMinutes: ticksToMinutes(raw.RunTimeTicks),
    file: info,
  };
}

/** 判断某个 Emby CollectionType 是否需要同步影视内容 */
export function isMediaCollection(collectionType) {
  const type = String(collectionType || '').toLowerCase();
  if (!type) return true; // 部分第三方实现不返回 CollectionType，按未知处理，尝试同步
  const skip = [
    'music',
    'audio',
    'books',
    'photos',
    'playlists',
    'boxsets',
    'livetv',
    'podcasts',
    'audiobooks',
    'others',
    'other',
  ];
  return !skip.includes(type);
}
