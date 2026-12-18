import { test } from 'node:test';
import assert from 'node:assert/strict';

const { librariesForMediaType } = await import('../src/modules/library/library.service.js');

function lib(id, collectionType) {
  return { id, collection_type: collectionType, name: `lib-${id}` };
}

test('按媒体类型筛选媒体库：电影只匹配 movies/mixed', () => {
  const libraries = [
    lib(1, 'movies'),
    lib(2, 'tvshows'),
    lib(3, 'mixed'),
    lib(4, 'music'),
    lib(5, null),
  ];
  const picked = librariesForMediaType(libraries, 'movie').map((item) => item.id);
  assert.deepEqual(picked, [1, 3, 5]);
});

test('按媒体类型筛选媒体库：剧集只匹配 tvshows/mixed', () => {
  const libraries = [
    lib(1, 'movies'),
    lib(2, 'tvshows'),
    lib(3, 'mixed'),
    lib(4, 'music'),
    lib(5, null),
  ];
  const picked = librariesForMediaType(libraries, 'series').map((item) => item.id);
  assert.deepEqual(picked, [2, 3, 5]);
});

test('未知/空媒体类型保守纳入全部库（向后兼容全库扫描）', () => {
  const libraries = [lib(1, 'movies'), lib(2, 'tvshows'), lib(3, 'music')];
  assert.deepEqual(librariesForMediaType(libraries, null).map((i) => i.id), [1, 2, 3]);
  assert.deepEqual(librariesForMediaType(libraries, 'unknown').map((i) => i.id), [1, 2, 3]);
});

test('大小写不敏感：MOVIES / TVSHOWS 也能匹配', () => {
  const libraries = [lib(1, 'MOVIES'), lib(2, 'TvShows')];
  assert.deepEqual(librariesForMediaType(libraries, 'movie').map((i) => i.id), [1]);
  assert.deepEqual(librariesForMediaType(libraries, 'series').map((i) => i.id), [2]);
});
