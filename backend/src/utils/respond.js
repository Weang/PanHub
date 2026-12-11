export function ok(res, data, status = 200) {
  res.status(status).json({ ok: true, data });
}

export function created(res, data, extra = {}) {
  res.status(201).json({ ok: true, data, ...extra });
}

export function noContent(res) {
  res.status(204).end();
}
