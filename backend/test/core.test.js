import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.PANHUB_LOG_LEVEL = 'error';

const { normalizeBaseUrl } = await import('../src/adapters/base/MediaServerAdapter.js');
const { buildMatchKey, normalizeTitle, pickResolution, ticksToMinutes, imageProxyPath, normalizeMovie, normalizeEpisode } = await import('../src/adapters/normalize.js');
const { encryptSecret, decryptSecret, maskSecret } = await import('../src/utils/crypto.js');
const { redact } = await import('../src/utils/logger.js');

test('服务地址归一化：补协议、去尾斜杠、去 web 页面后缀', () => {
  assert.equal(normalizeBaseUrl('192.168.1.10:8096'), 'http://192.168.1.10:8096');
  assert.equal(normalizeBaseUrl('http://192.168.1.10:8096/'), 'http://192.168.1.10:8096');
  assert.equal(normalizeBaseUrl('http://192.168.1.10:8096/emby/'), 'http://192.168.1.10:8096/emby');
  assert.equal(normalizeBaseUrl('http://192.168.1.10:8096/web/index.html'), 'http://192.168.1.10:8096');
  assert.equal(normalizeBaseUrl('https://media.example.com/emby/web'), 'https://media.example.com/emby');
  assert.throws(() => normalizeBaseUrl(''), /不能为空/);
});

test('标题归一化与去重键：跨服务器能匹配同一部片子', () => {
  assert.equal(normalizeTitle('The  Matrix：矩阵'), 'the matrix矩阵');
  assert.equal(buildMatchKey('流浪地球', 2019), '流浪地球|2019');
  assert.equal(buildMatchKey('流浪地球', 2019), buildMatchKey('  流浪地球 ', '2019'));
  assert.notEqual(buildMatchKey('沙丘', 2021), buildMatchKey('沙丘', 2024));
});

test('分辨率与时长换算', () => {
  assert.equal(pickResolution(3840, 2160), '4K');
  assert.equal(pickResolution(1920, 1080), '1080P');
  assert.equal(pickResolution(1280, 720), '720P');
  assert.equal(pickResolution(720, 480), '480P');
  assert.equal(pickResolution(0, 0), null);
  assert.equal(ticksToMinutes(600000000), 1);
  assert.equal(ticksToMinutes(null), null);
});

test('图片代理路径不携带 API Key', () => {
  const path = imageProxyPath(3, 'abc/123', { tag: 't1', maxHeight: 300 });
  assert.match(path, /^\/api\/images\/3\/abc%2F123\?/);
  assert.match(path, /maxHeight=300/);
  assert.match(path, /tag=t1/);
});

test('Emby 条目归一化：影片字段完整映射', () => {
  const raw = {
    Id: 'mv-1',
    Name: '流浪地球',
    OriginalTitle: 'The Wandering Earth',
    ProductionYear: 2019,
    Overview: '太阳即将毁灭',
    ProviderIds: { Tmdb: '535167', Imdb: 'tt7605074' },
    CommunityRating: 7.9,
    Genres: ['科幻', '灾难'],
    RunTimeTicks: 75000000000,
    DateCreated: '2024-05-01T10:00:00.0000000Z',
    ImageTags: { Primary: 'p1' },
    Path: '/media/movies/a/b.mkv',
    MediaSources: [
      {
        Container: 'mkv',
        Size: 8589934592,
        MediaStreams: [
          { Type: 'Video', Codec: 'hevc', Width: 3840, Height: 2160 },
          { Type: 'Audio', Codec: 'truehd' },
        ],
      },
    ],
  };
  const movie = normalizeMovie(raw, { serverId: 2, libraryExternalId: 'lib-1' });
  assert.equal(movie.kind, 'movie');
  assert.equal(movie.tmdbId, '535167');
  assert.equal(movie.imdbId, 'tt7605074');
  assert.equal(movie.year, 2019);
  assert.equal(movie.runtimeMinutes, 125);
  assert.equal(movie.matchKey, '流浪地球|2019');
  assert.deepEqual(movie.genres, ['科幻', '灾难']);
  assert.equal(movie.file.resolution, '4K');
  assert.equal(movie.file.videoCodec, 'hevc');
  assert.equal(movie.file.sizeBytes, 8589934592);
});

test('剧集归一化：季号/集号缺失时退化为 0，不抛异常', () => {
  const episode = normalizeEpisode({ Id: 'ep-1', Name: '特别篇', SeriesId: 'sr-1' }, { serverId: 1 });
  assert.equal(episode.seasonNumber, 0);
  assert.equal(episode.episodeNumber, 0);
  assert.equal(episode.seriesExternalId, 'sr-1');
});

test('凭据加密：可解密、不可见明文、掩码正确', () => {
  const plain = 'super-secret-api-key-1234';
  const encrypted = encryptSecret(plain);
  assert.notEqual(encrypted, plain);
  assert.ok(!encrypted.includes(plain));
  assert.equal(decryptSecret(encrypted), plain);
  assert.equal(maskSecret(plain), '****1234');
  // 兼容历史明文
  assert.equal(decryptSecret('legacy-plain-key'), 'legacy-plain-key');
});

test('日志脱敏：token/cookie 等字段不会落盘', () => {
  const payload = redact({
    apiKey: 'abc',
    nested: { cookie: 'c=1', Authorization: 'Bearer xyz' },
    url: 'http://h/api?a=1&api_key=secret',
    list: [{ token: 'ttt' }],
  });
  assert.equal(payload.apiKey, '***');
  assert.equal(payload.nested.cookie, '***');
  assert.equal(payload.nested.Authorization, '***');
  assert.ok(payload.url.includes('api_key=***'));
  assert.equal(payload.list[0].token, '***');
});
