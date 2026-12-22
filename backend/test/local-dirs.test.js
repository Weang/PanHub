import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startHarness } from './harness.js';
import { normalizeBrowsePath } from '../src/modules/system/localDir.service.js';

const h = await startHarness();
let root;

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'panhub-dirs-'));
  await fs.mkdir(path.join(root, '电影'));
  await fs.mkdir(path.join(root, '剧集'));
  await fs.writeFile(path.join(root, 'readme.txt'), 'x');
});

after(async () => {
  if (root) await fs.rm(root, { recursive: true, force: true });
  await h.close();
});

test('路径规范化：空值取根、去掉尾斜杠、拒绝相对路径与虚拟系统目录', () => {
  assert.equal(normalizeBrowsePath(''), path.sep);
  assert.equal(normalizeBrowsePath('/media/movies/'), '/media/movies');
  assert.throws(() => normalizeBrowsePath('media/movies'), /绝对路径/);
  assert.throws(() => normalizeBrowsePath('/proc/1'), /虚拟目录/);
});

test('本地目录接口只返回子目录与父路径，不含文件', async () => {
  const response = await h.api(`/api/system/local-dirs?path=${encodeURIComponent(root)}`);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.data.path, root);
  assert.deepEqual(new Set(response.body.data.dirs.map((item) => item.name)), new Set(['电影', '剧集']));
  assert.ok(response.body.data.dirs.every((item) => path.isAbsolute(item.path)));
  assert.equal(response.body.data.parent, path.dirname(root));
});

test('不存在的路径与文件路径明确报错', async () => {
  const missing = await h.api(`/api/system/local-dirs?path=${encodeURIComponent(path.join(root, 'nope'))}`);
  assert.equal(missing.status, 404);

  const file = await h.api(`/api/system/local-dirs?path=${encodeURIComponent(path.join(root, 'readme.txt'))}`);
  assert.equal(file.status, 422);
});
