/** Everything the screens need from a server. The online preview swaps in its own version. */
export interface Backend {
  call<T = any>(method: string, path: string, body?: unknown): Promise<T>
  upload?(path: string, file: File): Promise<unknown>
  /** Calls back when someone else changes something, if the backend can tell. */
  subscribe?(fn: () => void): () => void
}

export class ApiError extends Error {
  code: string
  constructor(code: string) { super(code); this.code = code }
}
