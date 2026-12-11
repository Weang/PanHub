/**
 * PanSou Mock：按真实接口结构返回，用于搜索链路测试。
 */
import http from 'node:http';

export const PANSOU_FIXTURES = {
  三体: [
    {
      title: '三体',
      content: '三体  2023 · 剧集',
      datetime: '2026-12-11T09:50:28.638913969+08:00',
      links: [
        { type: 'quark', url: 'https://pan.quark.cn/s/threebody4k', password: '', datetime: '2026-12-11T09:50:28Z' },
        { type: 'quark', url: 'https://pan.quark.cn/s/threebody4k', password: '', datetime: '2026-12-11T09:50:28Z' },
      ],
      images: ['https://img.example.com/three-body.webp'],
    },
    {
      title: '三体[全30集][国语中字].Three-Body.S01.2023.1080p.WEB-DL.H264',
      content: '三体 全30集',
      datetime: '2026-12-10T08:00:00Z',
      links: [{ type: 'quark', url: 'https://pan.quark.cn/s/threebody30', password: 'abcd' }],
      images: [],
    },
    {
      title: '三体 2022 动画版 全15集',
      content: '三体 2022',
      datetime: '2026-12-09T08:00:00Z',
      links: [{ type: 'aliyun', url: 'https://www.alipan.com/s/threebodyanim' }],
      images: [],
    },
  ],
  爱情公寓: [
    {
      title: '爱情公寓 全5季 1080P 中字',
      content: '爱情公寓 2009 · 电视剧',
      datetime: '2026-12-11T07:00:00Z',
      links: [{ type: 'quark', url: 'https://pan.quark.cn/s/ipartment5', password: '' }],
      images: [],
    },
  ],
};

export async function createMockPansou({ port = 0, host = '127.0.0.1', fixtures = PANSOU_FIXTURES } = {}) {
  const requestLog = [];

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    requestLog.push({ method: req.method, path: url.pathname });

    if (url.pathname !== '/api/search' || req.method !== 'POST') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 404, message: 'not found' }));
      return;
    }

    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      let body = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        body = {};
      }

      const keyword = String(body.kw || '').trim();
      // 与真实 PanSou 一致：空关键词返回「热门推荐」而不是报错
      const base = keyword ? fixtures[keyword] : Object.values(fixtures).flat();

      let results = base || [];
      if (Array.isArray(body.cloud_types) && body.cloud_types.length) {
        const allowed = new Set(body.cloud_types);
        results = results
          .map((entry) => ({ ...entry, links: entry.links.filter((link) => allowed.has(link.type)) }))
          .filter((entry) => entry.links.length);
      }

      const total = results.reduce((sum, entry) => sum + entry.links.length, 0);
      const payload = {
        code: 0,
        message: 'success',
        data: { total, results },
      };

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(payload));
    });
  });

  await new Promise((resolve) => server.listen(port, host, resolve));
  const actualPort = server.address().port;

  return {
    url: `http://${host}:${actualPort}`,
    port: actualPort,
    requestLog,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
