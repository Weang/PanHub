import { test } from 'node:test';
import assert from 'node:assert/strict';
import { uniqueName } from '../src/modules/transfer/transfer.service.js';

test('同名改名：无冲突时原样返回并占用名字', () => {
  const used = new Set();
  assert.equal(uniqueName('movie.mp4', used), 'movie.mp4');
  assert.ok(used.has('movie.mp4'));
});

test('同名改名：文件加 (2)/(3) 后缀，扩展名保留', () => {
  const used = new Set(['movie.mp4']);
  assert.equal(uniqueName('movie.mp4', used), 'movie (2).mp4');
  assert.equal(uniqueName('movie.mp4', used), 'movie (3).mp4');
});

test('同名改名：目录（无扩展名）同样加后缀', () => {
  const used = new Set(['喜人奇妙夜']);
  assert.equal(uniqueName('喜人奇妙夜', used), '喜人奇妙夜 (2)');
});

test('同名改名：跳过已占用的序号', () => {
  const used = new Set(['a.mkv', 'a (2).mkv', 'a (4).mkv']);
  assert.equal(uniqueName('a.mkv', used), 'a (3).mkv');
});

test('同名改名：点文件（开头点）不误判扩展名', () => {
  const used = new Set(['.hidden']);
  assert.equal(uniqueName('.hidden', used), '.hidden (2)');
});

test('同名改名：多中文点号文件名按最后扩展名拆分', () => {
  const used = new Set(['电影.国语中字.2026.mkv']);
  assert.equal(uniqueName('电影.国语中字.2026.mkv', used), '电影.国语中字.2026 (2).mkv');
});
