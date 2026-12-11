-- 电影合集（TMDB collection）
-- 合集的唯一真相来自 TMDB：本地只缓存合集基础信息与成员关系，
-- 便于离线浏览「合集中缺失的电影」，不猜测成员。

CREATE TABLE IF NOT EXISTS collection (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tmdb_collection_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  original_name TEXT,
  overview TEXT,
  poster_url TEXT,
  backdrop_url TEXT,
  item_count INTEGER NOT NULL DEFAULT 0,   -- TMDB 声明的成员总数
  fetched_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_collection_name ON collection(name);

-- 合集成员：既记录 TMDB 侧全部成员，也回填本地是否已入库
CREATE TABLE IF NOT EXISTS collection_item (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  collection_id INTEGER NOT NULL REFERENCES collection(id) ON DELETE CASCADE,
  tmdb_movie_id TEXT NOT NULL,
  title TEXT,
  original_title TEXT,
  year INTEGER,
  poster_url TEXT,
  release_date TEXT,
  overview TEXT,
  runtime_minutes INTEGER,
  rating REAL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  media_item_id INTEGER REFERENCES media_item(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (collection_id, tmdb_movie_id)
);
CREATE INDEX IF NOT EXISTS idx_collection_item_collection ON collection_item (collection_id, sort_order ASC);
CREATE INDEX IF NOT EXISTS idx_collection_item_media ON collection_item (media_item_id);
CREATE INDEX IF NOT EXISTS idx_collection_item_tmdb ON collection_item (tmdb_movie_id);

-- media_item 冗余 TMDB 合集 ID，详情页与列表可免联表判断
ALTER TABLE media_item ADD COLUMN tmdb_collection_id TEXT;
CREATE INDEX IF NOT EXISTS idx_media_item_collection ON media_item (tmdb_collection_id);
