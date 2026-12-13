import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractMediaFile } from '../src/adapters/fnos/FnosAdapter.js';

test('飞牛 media_stream.resolutions 解析为 4K/2160p', () => {
  const file = extractMediaFile({ media_stream: { resolutions: ['4k'], audio_type: null } });
  assert.equal(file.resolution, '2160p');
  assert.equal(file.path, null);
});

test('飞牛 1080p 分辨率解析', () => {
  const file = extractMediaFile({ media_stream: { resolutions: ['1080p'] } });
  assert.equal(file.resolution, '1080p');
});

test('多分辨率取最高', () => {
  const file = extractMediaFile({ media_stream: { resolutions: ['1080p', '2160p'] } });
  assert.equal(file.resolution, '2160p');
});

test('无 media_stream 时全部留空，不伪造', () => {
  const file = extractMediaFile({});
  assert.equal(file.resolution, null);
  assert.equal(file.path, null);
  assert.equal(file.sizeBytes, null);
});

test('file_name 有值时作为路径并解析扩展名', () => {
  const file = extractMediaFile({ file_name: '/影视/某剧/S01E01.mkv', media_stream: { resolutions: ['1080p'] } });
  assert.equal(file.path, '/影视/某剧/S01E01.mkv');
  assert.equal(file.container, 'mkv');
  assert.equal(file.resolution, '1080p');
});
