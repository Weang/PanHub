import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './harness.js';

const h = await startHarness();
const { getDb } = await import('../src/database/client.js');
const mediaRepo = await import('../src/modules/media/media.repository.js');

after(async () => {
  await h.close();
});

test('片库同步不覆盖已匹配 TMDB 的标题，未匹配条目仍随片库更新', () => {
  const db = getDb();
  const matchedId = Number(
    db
      .prepare(
        `INSERT INTO media_item (type, title, original_title, sort_title, year, match_key, metadata_state, tmdb_id)
         VALUES ('series', '新猫和老鼠', 'The Tom and Jerry Show', '新猫和老鼠', 2014, 'series|matched', 'matched', '47480')`,
      )
      .run().lastInsertRowid,
  );
  mediaRepo.upsertMediaItem(db, {
    type: 'series',
    title: '猫和老鼠2014',
    originalTitle: 'The Tom and Jerry Show',
    sortTitle: '猫和老鼠2014',
    year: 2014,
    tmdbId: '47480',
    matchKey: 'series|matched',
  });
  const matched = db.prepare('SELECT title, original_title, sort_title FROM media_item WHERE id = ?').get(matchedId);
  assert.equal(matched.title, '新猫和老鼠');
  assert.equal(matched.original_title, 'The Tom and Jerry Show');
  assert.equal(matched.sort_title, '新猫和老鼠');

  const unmatchedId = Number(
    db
      .prepare(
        `INSERT INTO media_item (type, title, original_title, year, match_key)
         VALUES ('series', '旧标题', 'Old Title', 2020, 'series|unmatched')`,
      )
      .run().lastInsertRowid,
  );
  mediaRepo.upsertMediaItem(db, {
    type: 'series',
    title: '新片库标题',
    originalTitle: 'New Title',
    year: 2020,
    matchKey: 'series|unmatched',
  });
  const unmatched = db.prepare('SELECT title, original_title FROM media_item WHERE id = ?').get(unmatchedId);
  assert.equal(unmatched.title, '新片库标题');
  assert.equal(unmatched.original_title, 'New Title');
});
