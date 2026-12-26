import http from './client.js';

export const api = {
  health: () => http.get('/health'),
  meta: () => http.get('/system/meta'),
  localDirs: (params) => http.get('/system/local-dirs', { params }),
  resetPreview: () => http.get('/system/reset-preview'),
  resetData: () => http.post('/system/reset-data', { confirm: 'CLEAR' }),
  dashboard: () => http.get('/dashboard'),

  servers: {
    list: () => http.get('/libraries'),
    get: (id) => http.get(`/libraries/${id}`),
    create: (payload) => http.post('/libraries', payload),
    update: (id, payload) => http.put(`/libraries/${id}`, payload),
    remove: (id) => http.delete(`/libraries/${id}`),
    test: (id) => http.post(`/libraries/${id}/test`),
    testConfig: (payload) => http.post('/libraries/test-config', payload),
    sync: (id, payload = {}) => http.post(`/libraries/${id}/sync`, payload),
    /** 手动「同步媒体服务器」：同步所有启用中的媒体服务器 */
    syncAll: () => http.post('/libraries/sync-all'),
    scan: (id, libraryExternalId) => http.post(`/libraries/${id}/scan`, { libraryExternalId }),
    libraries: (id) => http.get(`/libraries/${id}/libraries`),
  },

  collections: {
    list: (serverId) => http.get('/collections', { params: serverId ? { serverId } : {} }),
    detail: (id) => http.get(`/collections/${id}`),
  },

  /** 电影合集（TMDB collection） */
  movieCollections: {
    list: (params) => http.get('/movie-collections', { params }),
    stats: () => http.get('/movie-collections/stats'),
    missing: (params) => http.get('/movie-collections/missing', { params }),
    detail: (id) => http.get(`/movie-collections/${id}`),
    resolve: (tmdbId) => http.post('/movie-collections/resolve', { tmdbId }),
    refreshOne: (id) => http.post(`/movie-collections/${id}/refresh`),
    ingestMissing: (id, body = {}) => http.post(`/movie-collections/${id}/ingest-missing`, body),
    ingestSelected: (id, tmdbIds) => http.post(`/movie-collections/${id}/ingest-selected`, { tmdbIds }),
    refreshAll: () => http.post('/movie-collections/refresh'),
    /** 扫描本地电影补齐合集归属 + 拉取成员（修复存量合集不显示） */
    syncFromLibrary: (force = false) => http.post('/movie-collections/sync', { force }),
  },

  media: {
    list: (params) => http.get('/media', { params }),
    pending: (params) => http.get('/media/pending', { params }),
    detail: (id) => http.get(`/media/${id}`),
    episodes: (id, season) => http.get(`/media/${id}/episodes`, { params: season === null ? {} : { season } }),
    /** 只同步该影视所属的媒体库（mediaItemId，或 tmdbId + type） */
    refreshLibrary: (payload) => http.post('/media/refresh', payload),
    years: (type) => http.get('/media/years', { params: type ? { type } : {} }),
  },

  tasks: {
    list: (params) => http.get('/tasks', { params }),
    detail: (id) => http.get(`/tasks/${id}`),
    logs: (id, after = 0) => http.get(`/tasks/${id}/logs`, { params: { after } }),
    retry: (id) => http.post(`/tasks/${id}/retry`),
    cancel: (id) => http.post(`/tasks/${id}/cancel`),
    cleanup: (payload) => http.post('/tasks/cleanup', payload),
    types: () => http.get('/tasks/types'),
  },

  /** 在线影音库（TMDB） */
  discover: {
    options: () => http.get('/discover/options'),
    feed: (params) => http.get('/discover/feed', { params }),
    search: (params) => http.get('/discover/search', { params }),
    tmdbDetail: (params) => http.get('/discover/tmdb-detail', { params }),
    tmdbRelated: (params) => http.get('/discover/tmdb-related', { params }),
    tmdbSeason: (params) => http.get('/discover/tmdb-season', { params }),
  },

  resources: {
    search: (payload) => http.post('/resources/search', payload),
    /** 按 TMDB 影视条目搜索（先定片，再找资源） */
    tmdbSearch: (params) => http.get('/resources/tmdb-search', { params }),
    tmdbTitle: (params) => http.get('/resources/tmdb-title', { params }),
    localLookup: (params) => http.get('/resources/local-lookup', { params }),
    targetPath: (payload) => http.post('/resources/target-path', payload),
    list: (params) => http.get('/resources', { params }),
    facets: () => http.get('/resources/facets'),
    detail: (id) => http.get(`/resources/${id}`),
    files: (id) => http.get(`/resources/${id}/files`),
    favorite: (id, favorited) => http.post(`/resources/${id}/favorite`, { favorited }),
    check: (id) => http.post(`/resources/${id}/check`),
    test: (payload = {}) => http.post('/resources/test', payload),
  },

  /** 添加入库：搜索 → 自动选优 → 临时目录 → 整理重命名 */
  ingest: {
    preview: (payload) => http.post('/ingest/preview', payload),
    run: (payload) => http.post('/ingest/run', payload),
    runs: (params) => http.get('/ingest/runs', { params }),
  },

  /** 本地下载中心：入库/追更勾选下载后由独立任务异步执行 */
  downloads: {
    activeCount: () => http.get('/downloads/active-count'),
    groups: (params) => http.get('/downloads/groups', { params }),
    runs: (params) => http.get('/downloads/runs', { params }),
    detail: (id) => http.get(`/downloads/runs/${id}`),
    cancel: (id) => http.post(`/downloads/runs/${id}/cancel`, {}),
    remove: (id) => http.delete(`/downloads/runs/${id}`),
    pauseRun: (id) => http.post(`/downloads/runs/${id}/pause`, {}),
    resumeRun: (id) => http.post(`/downloads/runs/${id}/resume`, {}),
    pauseFile: (id, fid) => http.post(`/downloads/runs/${id}/files/${encodeURIComponent(fid)}/pause`, {}),
    resumeFile: (id, fid) => http.post(`/downloads/runs/${id}/files/${encodeURIComponent(fid)}/resume`, {}),
  },

  /** 预定：未播出影视到期自动入库并追更 */
  reservations: {
    list: () => http.get('/reservations'),
    create: (payload) => http.post('/reservations', payload),
    cancel: (id) => http.delete(`/reservations/${id}`),
  },

  cloud: {
    accounts: () => http.get('/cloud/accounts'),
    providers: () => http.get('/cloud/providers'),
    createAccount: (payload) => http.post('/cloud/accounts', payload),
    updateAccount: (id, payload) => http.put(`/cloud/accounts/${id}`, payload),
    deleteAccount: (id) => http.delete(`/cloud/accounts/${id}`),
    refreshAccount: (id) => http.post(`/cloud/accounts/${id}/refresh`, {}),
    sync: (payload = {}) => http.post('/cloud/accounts/sync', payload),
    test: (payload = {}) => http.post('/cloud/accounts/test', payload),
    qrToken: (payload) => http.post('/cloud/qr/token', payload || {}),
    qrStatus: (token) => http.get('/cloud/qr/status', { params: { token } }),
    qrConfirm: (payload) => http.post('/cloud/qr/confirm', payload),
    qrImageUrl: (token) => `/api/cloud/qr/image?token=${encodeURIComponent(token)}`,
    qrOptions: () => http.get('/cloud/qr/options'),
    qrLoginStart: (payload) => http.post('/cloud/qr/login/start', payload),
    qrLoginImageUrl: (session) => `/api/cloud/qr/login/image?session=${encodeURIComponent(session)}`,
    qrLoginStatus: (session) => http.get('/cloud/qr/login/status', { params: { session } }),
    qrLoginConfirm: (session, meta = {}) => http.post('/cloud/qr/login/confirm', { session, ...meta }),
    qrLoginCancel: (session) => http.post('/cloud/qr/login/cancel', { session }),
    browse: (params) => http.get('/cloud/browse', { params }),
    browseFiles: (params) => http.get('/cloud/browse-files', { params }),
    mkdir: (path) => http.post('/cloud/mkdir', { path }),
    /** 添加账号流程：用未保存的临时 Cookie 连接/列目录/新建文件夹 */
    connectCredential: (payload) => http.post('/cloud/connect', payload),
    browseCredential: (payload) => http.post('/cloud/browse-credential', payload),
    mkdirCredential: (payload) => http.post('/cloud/mkdir-credential', payload),
  },

  transfers: {
    create: (payload) => http.post('/transfers', payload),
    list: (params) => http.get('/transfers', { params }),
    detail: (id) => http.get(`/transfers/${id}`),
    stats: () => http.get('/transfers/stats'),
    retry: (id) => http.post(`/transfers/${id}/retry`),
  },

  metadata: {
    status: () => http.get('/metadata/status'),
    scan: (payload = {}) => http.post('/metadata/scan', payload),
    test: (payload = {}) => http.post('/metadata/test', payload),
  },

  missing: {
    overview: () => http.get('/missing/overview'),
    list: (params) => http.get('/missing', { params }),
    episodes: (params) => http.get('/missing/episodes', { params }),
    scan: (payload = {}) => http.post('/missing/scan', payload),
    detail: (mediaItemId) => http.get(`/missing/media/${mediaItemId}`),
  },

  follow: {
    rules: (params) => http.get('/follow/rules', { params }),
    suggestions: (params) => http.get('/follow/suggestions', { params }),
    rule: (id) => http.get(`/follow/rules/${id}`),
    createRule: (payload) => http.post('/follow/rules', payload),
    updateRule: (id, payload) => http.put(`/follow/rules/${id}`, payload),
    deleteRule: (id) => http.delete(`/follow/rules/${id}`),
    runRule: (id, payload = {}) => http.post(`/follow/rules/${id}/run`, payload),
    runs: (params) => http.get('/follow/runs', { params }),
    pending: () => http.get('/follow/pending'),
    cancelPending: (runId) => http.delete(`/follow/pending/${runId}`),
    preview: (mediaItemId) => http.get('/follow/preview', { params: { mediaItemId } }),
    check: (mediaItemIds = null) => http.post('/follow/check', mediaItemIds ? { mediaItemIds } : {}),
    supplement: (payload) => http.post('/follow/supplement', payload),
    supplementOneshot: (payload) => http.post('/follow/supplement-oneshot', payload),
  },

  settings: {
    list: () => http.get('/settings'),
    update: (values) => http.put('/settings', { values }),
    testWebhook: (payload = {}) => http.post('/settings/webhook/test', payload),
  },
};

export default api;
