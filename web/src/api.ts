import { ApiError, type Backend } from './backend.ts'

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

const http: Backend = {
  call: (method, path, body) => send(method, path, body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
  upload: (path, file) => { const f = new FormData(); f.append('file', file); return send('POST', path, { body: f }) },
}

export const isPreview = import.meta.env.MODE === 'preview'
export const backend: Backend = isPreview ? (await import('./preview.ts')).backend : http
export const api = {
  get: <T,>(p: string) => backend.call<T>('GET', p),
  post: <T = any,>(p: string, b: unknown = {}) => backend.call<T>('POST', p, b),
  patch: <T = any,>(p: string, b: unknown) => backend.call<T>('PATCH', p, b),
  del: (p: string) => backend.call('DELETE', p),
}
