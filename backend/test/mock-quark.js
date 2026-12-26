/**
 * 夸克网盘 Mock：按真实接口的响应结构实现，用于端到端测试。
 * 覆盖：账号信息、容量、目录、建目录、重命名、分享解析、分享列表、转存、任务轮询。
 */
import http from 'node:http';

let fidSeq = 0;
function nextFid(prefix = 'f') {
  fidSeq += 1;
  return `${prefix}${String(fidSeq).padStart(6, '0')}`;
}

export async function createMockQuark({
  port = 0,
  host = '127.0.0.1',
  nickname = '测试账号',
  cookie = 'test-cookie',
  share = null,
  shares = null,
  tree = null,
  contentChunks = null, // 可选：{ count, delayMs, size } 让 /file-content 分块慢速输出，用于下载进度/取消测试
} = {}) {
  // 文件表：fid -> node
  const nodes = new Map();
  nodes.set('0', { fid: '0', name: '', isDir: true, parent: null, size: 0, updatedAt: Date.now() });

  function addNode({ name, parent = '0', isDir = false, size = 0 }) {
    const fid = nextFid(isDir ? 'd' : 'f');
    nodes.set(fid, { fid, name, isDir, parent, size, updatedAt: Date.now() });
    return nodes.get(fid);
  }

  // 预置目录树
  const seed = tree || [
    { name: '影音库', isDir: true, children: [{ name: '剧集', isDir: true, children: [{ name: '示例剧', isDir: true, children: [] }] }] },
    { name: '我的备份', isDir: true, children: [] },
  ];

  function seedNodes(items, parent = '0') {
    for (const item of items) {
      const node = addNode({ name: item.name, parent, isDir: Boolean(item.isDir), size: item.size || 0 });
      if (item.children?.length) seedNodes(item.children, node.fid);
    }
  }
  seedNodes(seed);

  // 分享内容（独立的一棵树，带 token）；支持 shares 数组模拟多个分享
  const defaultShareTree = {
    shareId: 'testshare01',
    passcode: '',
    title: '示例剧 第一季',
    items: [
      {
        name: '示例剧 (2023) S01',
        isDir: true,
        children: [
          { name: '1080P', isDir: true, children: [
            { name: 'S01E01.mp4', size: 800 * 1024 * 1024 },
            { name: 'S01E02.mp4', size: 810 * 1024 * 1024 },
          ] },
          { name: 'S01E03.mp4', size: 790 * 1024 * 1024 },
        ],
      },
      { name: '说明.txt', size: 1024 },
    ],
  };
  const shareList = Array.isArray(shares) && shares.length ? shares : [share || defaultShareTree];
  // shareId -> { tree, nodes: Map(fid -> node), stoken }
  const shareStores = new Map();
  let sSeq = 0;
  function seedShare(tree, nodesMap, items, parent = '0') {
    for (const item of items) {
      sSeq += 1;
      const fid = `s${String(sSeq).padStart(5, '0')}`;
      nodesMap.set(fid, {
        fid,
        name: item.name,
        isDir: Boolean(item.isDir),
        parent,
        size: item.size || 0,
        token: `tok_${fid}`,
      });
      if (item.children?.length) seedShare(tree, nodesMap, item.children, fid);
    }
  }
  for (const tree of shareList) {
    const nodesMap = new Map();
    nodesMap.set('0', { fid: '0', name: '', isDir: true, parent: null, size: 0 });
    seedShare(tree, nodesMap, tree.items || []);
    shareStores.set(String(tree.shareId), { tree, nodes: nodesMap, stoken: `stoken_${tree.shareId}` });
  }
  // 全局分享节点索引（跨分享 fid 唯一），供转存时按 fid 反查所属分享
  const shareNodes = new Map();
  for (const store of shareStores.values()) {
    for (const node of store.nodes.values()) {
      if (node.fid !== '0') shareNodes.set(node.fid, { ...node, shareId: store.tree.shareId });
    }
  }
  const shareTree = shareList[0];

  const tasks = new Map();
  const requestLog = [];

  function send(res, payload, status = 200) {
    const body = JSON.stringify(payload);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(body);
  }

  function childrenOf(parent, table = nodes) {
    return [...table.values()]
      .filter((node) => node.parent === parent && node.fid !== '0')
      .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
  }

  function toApiFile(node, { withToken = false } = {}) {
    return {
      fid: node.fid,
      file_name: node.name,
      file_type: node.isDir ? 0 : 1,
      size: node.size,
      updated_at: node.updatedAt,
      ...(withToken ? { share_fid_token: node.token, include_items: 0 } : {}),
    };
  }

  function readBody(req) {
    return new Promise((resolve) => {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', () => {
        if (!raw) return resolve({});
        try {
          resolve(JSON.parse(raw));
        } catch {
          resolve({});
        }
      });
    });
  }

  /** 复制分享节点（递归）到目标目录 */
  function copyShareNodes(store, sourceFid, targetParent) {
    const source = store.nodes.get(sourceFid);
    if (!source) return null;
    const created = addNode({
      name: source.name,
      parent: targetParent,
      isDir: source.isDir,
      size: source.size,
    });
    if (source.isDir) {
      for (const child of childrenOf(sourceFid, store.nodes)) {
        copyShareNodes(store, child.fid, created.fid);
      }
    }
    return created;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const pathname = url.pathname;
    requestLog.push({ method: req.method, path: pathname });
    const body = req.method === 'POST' ? await readBody(req) : {};

    // ---- 账号 ----
    if (pathname === '/account/info') {
      if (req.headers.cookie !== cookie) {
        return send(res, { success: false, code: 'require login', message: 'require login' });
      }
      return send(res, {
        success: true,
        code: 'OK',
        data: { nickname, avatarUri: '', member_type: 'NORMAL' },
      });
    }

    // ---- 容量 ----
    if (pathname === '/1/clouddrive/member') {
      return send(res, {
        code: 0,
        status: 200,
        data: { data: { total_capacity: 1024 ** 4, use_capacity: 1024 ** 3 } },
      });
    }

    // ---- 目录列表 ----
    if (pathname === '/1/clouddrive/file/sort') {
      const parent = url.searchParams.get('pdir_fid') || '0';
      const page = Number(url.searchParams.get('_page')) || 1;
      const size = Number(url.searchParams.get('_size')) || 50;
      const list = childrenOf(parent);
      const sliced = list.slice((page - 1) * size, page * size);
      return send(res, {
        code: 0,
        status: 200,
        message: 'ok',
        data: { list: sliced.map((node) => toApiFile(node)) },
        metadata: { _total: list.length, _page: page, _size: size },
      });
    }

    // ---- 建目录 / 重命名 ----
    if (pathname === '/1/clouddrive/file' && req.method === 'POST') {
      const parent = String(body.pdir_fid || '0');
      const name = String(body.file_name || '');
      if (!name) return send(res, { code: 400, message: '缺少目录名' });
      const exists = childrenOf(parent).find((node) => node.isDir && node.name === name);
      if (exists) return send(res, { code: 0, status: 200, data: { fid: exists.fid } });
      const node = addNode({ name, parent, isDir: true });
      return send(res, { code: 0, status: 200, data: { fid: node.fid } });
    }

    if (pathname === '/1/clouddrive/file/rename' && req.method === 'POST') {
      const node = nodes.get(String(body.fid));
      if (!node) return send(res, { code: 404, message: '文件不存在' });
      node.name = String(body.file_name);
      return send(res, { code: 0, status: 200, data: {} });
    }

    if (pathname === '/1/clouddrive/file/move' && req.method === 'POST') {
      const fids = Array.isArray(body.filelist) ? body.filelist.map(String) : [];
      const to = String(body.to_pdir_fid || '0');
      for (const fid of fids) {
        const node = nodes.get(fid);
        if (!node) return send(res, { code: 404, message: '文件不存在' });
        node.parent = to;
      }
      return send(res, { code: 0, status: 200, data: {} });
    }

    // ---- 分享 token ----
    if (pathname === '/1/clouddrive/share/sharepage/token' && req.method === 'POST') {
      const store = shareStores.get(String(body.pwd_id));
      if (!store) {
        return send(res, { code: 41008, message: '分享不存在或已失效' });
      }
      if (String(body.passcode || '') !== String(store.tree.passcode || '')) {
        return send(res, { code: 41009, message: '提取码错误' });
      }
      return send(res, { code: 0, status: 200, data: { stoken: store.stoken } });
    }

    // ---- 分享列表 ----
    if (pathname === '/1/clouddrive/share/sharepage/detail') {
      const stoken = url.searchParams.get('stoken');
      const store = [...shareStores.values()].find((item) => item.stoken === stoken);
      if (!store) {
        return send(res, { code: 41010, message: 'stoken 无效' });
      }
      const parent = url.searchParams.get('pdir_fid') || '0';
      const list = childrenOf(parent, store.nodes);
      return send(res, {
        code: 0,
        status: 200,
        data: { list: list.map((node) => toApiFile(node, { withToken: true })) },
        metadata: { _total: list.length },
      });
    }

    // ---- 转存 ----
    if (pathname === '/1/clouddrive/share/sharepage/save' && req.method === 'POST') {
      const store = shareStores.get(String(body.pwd_id));
      if (!store) return send(res, { code: 41008, message: '分享不存在或已失效' });
      if (String(body.stoken || '') !== store.stoken) return send(res, { code: 41010, message: 'stoken 无效' });
      const target = String(body.to_pdir_fid || '0');
      const fids = Array.isArray(body.fid_list) ? body.fid_list : [];
      const tokens = Array.isArray(body.fid_token_list) ? body.fid_token_list : [];
      if (fids.length !== tokens.length) {
        return send(res, { code: 400, message: '参数不一致' });
      }
      for (let index = 0; index < fids.length; index += 1) {
        const source = store.nodes.get(String(fids[index]));
        if (!source) return send(res, { code: 41011, message: '分享文件不存在' });
        if (source.token !== tokens[index]) return send(res, { code: 41012, message: 'token 不匹配' });
      }
      const taskId = `task_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      // 立即写入文件（模拟秒传），任务状态直接成功
      for (const fid of fids) copyShareNodes(store, String(fid), target);
      tasks.set(taskId, { status: 2, message: '' });
      return send(res, { code: 0, status: 200, data: { task_id: taskId } });
    }

    // ---- 任务 ----
    if (pathname === '/1/clouddrive/task') {
      const taskId = url.searchParams.get('task_id');
      const task = tasks.get(taskId);
      if (!task) return send(res, { code: 404, message: '任务不存在' });
      return send(res, { code: 0, status: 200, data: task });
    }

    // ---- 下载与删除 ----
    if (pathname === '/1/clouddrive/file/download' && req.method === 'POST') {
      const fids = Array.isArray(body.fids) ? body.fids.map(String) : [];
      return send(res, {
        code: 0,
        status: 200,
        data: fids.map((fid) => ({
          fid,
          file_name: nodes.get(fid)?.name || fid,
          download_url: `${baseUrl}/file-content?fid=${encodeURIComponent(fid)}`,
        })),
      });
    }

    if (pathname === '/file-content' && req.method === 'GET') {
      const fid = String(url.searchParams.get('fid') || '');
      const node = nodes.get(fid);
      if (!node) return send(res, { message: '文件不存在' }, 404);
      const chunk = Buffer.from(`mock-content:${node.name}`);
      if (contentChunks) {
        const count = Math.max(1, Number(contentChunks.count) || 10);
        const delayMs = Math.max(0, Number(contentChunks.delayMs) || 20);
        const piece = Math.max(1, Math.ceil(chunk.length / count));
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(chunk.length) });
        let sent = 0;
        const tick = () => {
          if (sent >= chunk.length) return res.end();
          res.write(chunk.subarray(sent, Math.min(sent + piece, chunk.length)));
          sent += piece;
          setTimeout(tick, delayMs);
        };
        return tick();
      }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(chunk);
      return;
    }

    if (pathname === '/1/clouddrive/file/delete' && req.method === 'POST') {
      const fids = Array.isArray(body.filelist) ? body.filelist.map(String) : [];
      for (const fid of fids) nodes.delete(fid);
      return send(res, { code: 0, status: 200, data: {} });
    }

    return send(res, { code: 404, message: `未实现：${pathname}` }, 404);
  });

  await new Promise((resolve) => server.listen(port, host, resolve));
  const actualPort = server.address().port;
  const baseUrl = `http://${host}:${actualPort}`;

  return {
    url: baseUrl,
    port: actualPort,
    cookie,
    shareId: shareTree.shareId,
    passcode: shareTree.passcode,
    endpoints: { drive: baseUrl, share: baseUrl, account: baseUrl },
    /** 列出某个目录的真实节点（供断言） */
    list: (parent = '0') => childrenOf(parent).map((node) => ({ ...node })),
    findByName: (name) => [...nodes.values()].find((node) => node.name === name) || null,
    requestLog,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
