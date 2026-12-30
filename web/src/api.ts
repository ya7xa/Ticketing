export class ApiError extends Error {
  code: string
  constructor(code: string) { super(code); this.code = code }
}

async function send(method: string, path: string, init: RequestInit) {
  let r: Response
  try {
    r = await fetch('api' + path, { method, credentials: 'same-origin', ...init, headers: { 'x-requested-with': 'app', ...init.headers } })
  } catch {
    throw new ApiError('offline')
  }
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new ApiError(data.error ?? 'server_error')
  return data
}
const json = (method: string, path: string, body?: unknown) =>
  send(method, path, body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })

export const api = {
  get: <T,>(p: string): Promise<T> => json('GET', p),
  post: <T = any,>(p: string, b: unknown = {}): Promise<T> => json('POST', p, b),
  put: <T = any,>(p: string, b: unknown = {}): Promise<T> => json('PUT', p, b),
  patch: <T = any,>(p: string, b: unknown): Promise<T> => json('PATCH', p, b),
  del: (p: string) => json('DELETE', p),
  upload: <T = any,>(p: string, file: File): Promise<T> => { const f = new FormData(); f.append('file', file); return send('POST', p, { body: f }) },
}
