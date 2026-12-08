/** Framework-free HTTP error. NestJS maps it with HttpErrorFilter; the Worker router maps it directly. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export const badRequest = (message: string) => new HttpError(400, message);
export const notFound = (message: string) => new HttpError(404, message);
export const forbidden = (message: string) => new HttpError(403, message);

/** Same body shape as NestJS errors, so the demo page reads `message` from both servers. */
export function errorBody(status: number, message: string) {
  return { statusCode: status, message };
}
