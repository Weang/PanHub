import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';
import {
  buildReservationQuery,
  filterReservations,
  parseReservationType,
  reservationPoster,
  reservationStatus,
  reservationTagType,
} from '../../frontend/src/utils/reservationView.js';

const h = await startHarness();
after(async () => { await h.close(); });

const SAMPLES = [
  { id: 1, type: 'series', title: '剧集 A' },
  { id: 2, type: 'movie', title: '电影 B' },
  { id: 3, type: 'movie', title: '电影 C' },
];

test('预定分栏：URL type 非法回退全部，剧集/电影各自过滤', () => {
  assert.equal(parseReservationType({ type: 'series' }), 'series');
  assert.equal(parseReservationType({ type: 'unknown' }), 'all');
  assert.deepEqual(buildReservationQuery('all'), {});
  assert.deepEqual(buildReservationQuery('movie'), { type: 'movie' });
  assert.deepEqual(filterReservations(SAMPLES, 'series').map((item) => item.id), [1]);
  assert.deepEqual(filterReservations(SAMPLES, 'movie').map((item) => item.id), [2, 3]);
  assert.equal(filterReservations(SAMPLES, 'all').length, 3);
  assert.deepEqual(filterReservations(null, 'all'), []);
});

test('预定状态文案：等待上映不显示标签，入库中/已完成/暂未找到资源正常显示', () => {
  assert.deepEqual(reservationStatus('pending'), { label: '', tone: '' });
  assert.equal(reservationStatus('running').label, '入库中');
  assert.equal(reservationStatus('done').tone, 'success');
  // 已上映但未找到资源（含历史 failed）：不提示失败
  assert.deepEqual(reservationStatus('no_resource'), { label: '暂未找到资源', tone: '' });
  assert.deepEqual(reservationStatus('failed'), { label: '暂未找到资源', tone: '' });
});

test('预定海报墙：封面副标题显示完整上映时间（无日期为上映待定），类型与标题正确，状态映射到 el-tag', () => {
  assert.deepEqual(
    reservationPoster({ id: 7, type: 'series', title: '剧集 D', tmdbId: 123, releaseDate: '2025-08-09', posterUrl: 'https://img.example.com/d.jpg' }),
    { id: 7, type: 'series', title: '剧集 D', year: '上映 2025-08-09', posterUrl: 'https://img.example.com/d.jpg', overview: '', genres: [] },
  );
  assert.deepEqual(
    reservationPoster({ id: 7, type: 'series', title: '剧集 D', releaseDate: '2025-08-09', overview: '简介', genres: ['动画'] }),
    { id: 7, type: 'series', title: '剧集 D', year: '上映 2025-08-09', posterUrl: undefined, overview: '简介', genres: ['动画'] },
  );
  assert.equal(reservationPoster({ id: 8, type: 'movie', tmdbId: 456 }).title, 'TMDB 456');
  assert.equal(reservationPoster({ id: 8, type: 'movie', tmdbId: 456 }).year, '上映待定');
  assert.equal(reservationPoster({ id: 8, type: 'movie', tmdbId: 456 }).type, 'movie');
  assert.equal(reservationTagType('pending'), 'info');
  assert.equal(reservationTagType('running'), 'warning');
  assert.equal(reservationTagType('done'), 'success');
  assert.equal(reservationTagType('no_resource'), 'info');
  assert.equal(reservationTagType('failed'), 'info');
});

test('预定 API：创建剧集与电影、列表可取、重复预定不新建、取消后移除', async () => {
  const first = await h.api('/api/reservations', {
    method: 'POST',
    body: {
      tmdbId: 910001,
      type: 'series',
      title: '测试剧集',
      posterUrl: 'https://img.example.com/a.jpg',
      releaseDate: '2027-01-01',
      overview: '预定剧集简介',
      genres: ['动画', '冒险'],
    },
  });
  assert.equal(first.status, 200);
  assert.equal(first.body.data.existing, false);
  assert.ok(first.body.data.reservation.id);

  const second = await h.api('/api/reservations', {
    method: 'POST',
    body: { tmdbId: 910002, type: 'movie', title: '测试电影', releaseDate: '2026-12-25' },
  });
  assert.equal(second.status, 200);

  const duplicate = await h.api('/api/reservations', {
    method: 'POST',
    body: { tmdbId: 910001, type: 'series', title: '测试剧集' },
  });
  assert.equal(duplicate.body.data.existing, true);
  assert.equal(duplicate.body.data.reservation.id, first.body.data.reservation.id);

  const list = await h.api('/api/reservations');
  assert.equal(list.status, 200);
  const items = list.body.data.items;
  assert.deepEqual(filterReservations(items, 'series').map((item) => item.tmdbId), ['910001']);
  assert.deepEqual(filterReservations(items, 'movie').map((item) => item.tmdbId), ['910002']);
  const series = items.find((item) => item.tmdbId === '910001');
  assert.equal(series.title, '测试剧集');
  assert.equal(series.releaseDate, '2027-01-01');
  assert.equal(series.status, 'pending');
  assert.equal(series.overview, '预定剧集简介');
  assert.deepEqual(series.genres, ['动画', '冒险']);
  const movie = items.find((item) => item.tmdbId === '910002');
  assert.equal(movie.overview, '');
  assert.deepEqual(movie.genres, []);

  const cancelled = await h.api(`/api/reservations/${series.id}`, { method: 'DELETE' });
  assert.equal(cancelled.body.data.cancelled, true);
  const afterCancel = await h.api('/api/reservations');
  assert.ok(!afterCancel.body.data.items.some((item) => item.id === series.id));
});
