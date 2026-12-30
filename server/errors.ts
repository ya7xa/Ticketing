/** Thrown anywhere in a request. `code` is what the browser translates; it never carries internal detail. */
export class HttpError extends Error {
  status: number
  code: string
  constructor(status: number, code: string) {
    super(code)
    this.status = status
    this.code = code
  }
}
export const notFound = () => new HttpError(404, 'not_found')
export const forbidden = () => new HttpError(403, 'forbidden')
