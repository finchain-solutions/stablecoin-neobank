/** An error that is safe to show to the caller. Anything else becomes a plain 500. */
export class AppError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}
export const notFound = (what: string) => new AppError(404, 'not_found', `${what} not found`)
export const conflict = (code: string, message: string) => new AppError(409, code, message)
export const invalid = (message: string) => new AppError(400, 'invalid', message)
