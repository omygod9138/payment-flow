import { type ArgumentsHost, Catch, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { errorBody, HttpError } from './http-error.js';

/** Maps the shared HttpError to the same JSON body NestJS uses for its own exceptions. */
@Catch(HttpError)
export class HttpErrorFilter implements ExceptionFilter {
  catch(err: HttpError, host: ArgumentsHost) {
    host.switchToHttp().getResponse<Response>().status(err.status).json(errorBody(err.status, err.message));
  }
}
