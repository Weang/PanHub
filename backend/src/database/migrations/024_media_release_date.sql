-- 发行时间：影片取 TMDB release_date，剧集取 first_air_date，用于影视库按发行时间排序。
ALTER TABLE media_item ADD COLUMN release_date TEXT;

UPDATE media_item
SET release_date = (
  SELECT COALESCE(
    json_extract(md.payload, '$.release_date'),
    json_extract(md.payload, '$.first_air_date')
  )
  FROM metadata md
  WHERE md.media_item_id = media_item.id AND md.source = 'tmdb'
  LIMIT 1
)
WHERE release_date IS NULL;
