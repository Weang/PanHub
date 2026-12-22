import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Errors } from '../../utils/errors.js';

/**
 * 本地目录浏览（供设置页选择下载目录）。
 * 只列子目录、不返回文件，也不读取任何文件内容。
 * 虚拟文件系统目录没有浏览意义且可能极大，直接拒绝。
 */
const BLOCKED_ROOTS = ['/proc', '/sys', '/dev', '/run'];

export function normalizeBrowsePath(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return path.sep;
  if (!path.isAbsolute(raw)) throw Errors.validation('请选择或填写绝对路径');
  const normalized = path.normalize(raw);
  if (BLOCKED_ROOTS.some((root) => normalized === root || normalized.startsWith(`${root}${path.sep}`))) {
    throw Errors.validation('系统虚拟目录不可浏览');
  }
  const root = path.parse(normalized).root;
  return normalized === root ? root : normalized.replace(/[\\/]+$/, '');
}

export async function listLocalDirs(input) {
  const target = normalizeBrowsePath(input);
  let entries;
  try {
    entries = await fs.readdir(target, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') throw Errors.notFound('目录不存在或不可访问');
    if (error.code === 'ENOTDIR') throw Errors.validation('这不是一个目录');
    if (error.code === 'EACCES' || error.code === 'EPERM') throw Errors.badRequest('没有权限读取该目录');
    throw Errors.internal(`读取目录失败：${error.message}`);
  }
  const dirs = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({ name: entry.name, path: path.join(target, entry.name) }))
    .sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-CN'));
  const parent = path.dirname(target);
  return { path: target, parent: parent === target ? null : parent, dirs };
}
