import { getDb } from '../../database/client.js';

const now = () => new Date().toISOString();

/** 预定列表：已完成（已找到资源）的预定移出预定影视页，不再展示 */
export function listReservations() {
  return getDb()
    .prepare("SELECT * FROM reservation WHERE status != 'done' ORDER BY created_at DESC")
    .all();
}

/** 按登记入库任务 ID 查正在等待结果的预定（入库成功后立即结算用） */
export function getRunningByTaskId(taskId) {
  if (!taskId) return null;
  return getDb()
    .prepare("SELECT * FROM reservation WHERE status = 'running' AND run_task_id = ?")
    .get(taskId) || null;
}

export function getReservation(id) {
  return getDb().prepare('SELECT * FROM reservation WHERE id = ?').get(id) || null;
}

export function getByTmdb(tmdbId, type) {
  return getDb()
    .prepare('SELECT * FROM reservation WHERE tmdb_id = ? AND type = ?')
    .get(String(tmdbId), String(type)) || null;
}

export function createReservation({ tmdbId, type, title, posterUrl, releaseDate, overview = null, genres = null }) {
  const at = now();
  const info = getDb()
    .prepare(
      `INSERT INTO reservation (tmdb_id, type, title, poster_url, release_date, overview, genres, status, created_at, updated_at)
       VALUES (@tmdbId, @type, @title, @posterUrl, @releaseDate, @overview, @genres, 'pending', @at, @at)`,
    )
    .run({
      tmdbId: String(tmdbId),
      type: String(type),
      title: title || null,
      posterUrl: posterUrl || null,
      releaseDate: releaseDate || null,
      overview: overview || null,
      genres: Array.isArray(genres) && genres.length ? JSON.stringify(genres) : null,
      at,
    });
  return getReservation(Number(info.lastInsertRowid));
}

export function deleteReservation(id) {
  return getDb().prepare('DELETE FROM reservation WHERE id = ?').run(id).changes > 0;
}

/** 到上映时间（release_date 为空视为可立即执行）且状态 pending 的预定；已上映但暂未找到资源的按周期重试 */
export function listDueReservations(today, retryBefore = null) {
  const db = getDb();
  if (retryBefore) {
    return db
      .prepare(
        `SELECT * FROM reservation
         WHERE (status = 'pending' AND (release_date IS NULL OR release_date = '' OR release_date <= ?))
            OR (status = 'no_resource' AND updated_at <= ?)
         ORDER BY release_date ASC`,
      )
      .all(today, retryBefore);
  }
  return db
    .prepare(
      `SELECT * FROM reservation
       WHERE status = 'pending' AND (release_date IS NULL OR release_date = '' OR release_date <= ?)
       ORDER BY release_date ASC`,
    )
    .all(today);
}

export function listRunningReservations() {
  return getDb()
    .prepare("SELECT * FROM reservation WHERE status = 'running' ORDER BY updated_at ASC")
    .all();
}

export function markRunning(id, taskId) {
  getDb()
    .prepare("UPDATE reservation SET status = 'running', run_task_id = ?, updated_at = ? WHERE id = ?")
    .run(taskId ?? null, now(), id);
  return getReservation(id);
}

export function markDone(id) {
  getDb()
    .prepare("UPDATE reservation SET status = 'done', updated_at = ? WHERE id = ?")
    .run(now(), id);
  return getReservation(id);
}

/** 已上映但暂未找到可用资源：不标记失败，等待后续周期重试 */
export function markNoResource(id) {
  getDb()
    .prepare("UPDATE reservation SET status = 'no_resource', last_error = NULL, updated_at = ? WHERE id = ?")
    .run(now(), id);
  return getReservation(id);
}

export function markFailed(id, error) {
  getDb()
    .prepare("UPDATE reservation SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?")
    .run(String(error || '').slice(0, 500), now(), id);
  return getReservation(id);
}
