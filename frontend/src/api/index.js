import http from './client.js';

export const api = {
  health: () => http.get('/health'),
  meta: () => http.get('/system/meta'),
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
    libraries: (id) => http.get(`/libraries/${id}/libraries`),
  },

  collections: {
    list: (serverId) => http.get('/collections', { params: serverId ? { serverId } : {} }),
    detail: (id) => http.get(`/collections/${id}`),
  },

  media: {
    list: (params) => http.get('/media', { params }),
    detail: (id) => http.get(`/media/${id}`),
    episodes: (id, season) => http.get(`/media/${id}/episodes`, { params: season === null ? {} : { season } }),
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

  settings: {
    list: () => http.get('/settings'),
    update: (values) => http.put('/settings', { values }),
  },
};

export default api;
