import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DIR_PATH_HINT, validateLocalDirPath } from '../../frontend/src/utils/localPath.js';

/**
 * 设置页本地目录输入回归：
 * 浏览器目录名绝不能被当成绝对路径；只能做格式校验，且不能显示虚假的「已验证」。
 */
test('绝对路径格式通过：POSIX / Windows 盘符 / UNC', () => {
  for (const value of ['/media/movies', '/app/data/影音库', 'D:\\媒体\\电影', 'D:/Media/TV', '\\\\nas\\media\\movies']) {
    const result = validateLocalDirPath(value);
    assert.equal(result.valid, true, value);
    assert.equal(result.state, 'valid', value);
    assert.match(result.message, /仅校验格式/);
  }
});

test('浏览器目录名、相对路径、家目录简写均判为无效', () => {
  for (const value of ['movies', '电影', './media', '../media', '~/Movies', 'media/movies']) {
    const result = validateLocalDirPath(value);
    assert.equal(result.valid, false, value);
    assert.equal(result.state, 'invalid', value);
    assert.match(result.message, /绝对路径/);
  }
});

test('空值允许保存，但明确提示「留空表示不设置」', () => {
  for (const value of ['', '   ', null, undefined]) {
    const result = validateLocalDirPath(value);
    assert.equal(result.valid, true);
    assert.equal(result.state, 'empty');
    assert.match(result.message, /留空/);
  }
});

test('控制字符与换行不进入配置', () => {
  for (const value of ['/media\n/movies', '/media\0movies', ' movies ']) {
    assert.equal(validateLocalDirPath(value).valid, false, JSON.stringify(value));
  }
});

test('提示文案明确说明 Docker 下是容器内路径，且不承诺已验证存在', () => {
  assert.match(DIR_PATH_HINT, /Docker/);
  assert.match(DIR_PATH_HINT, /容器内路径/);
  assert.doesNotMatch(validateLocalDirPath('/media/movies').message, /已验证|验证通过/);
});
