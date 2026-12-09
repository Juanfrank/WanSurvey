import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';

/** 404 with a code (`NOT_FOUND` unless the caller needs another) and a message. */
export const notFound = (message: string, code = 'NOT_FOUND') =>
  new NotFoundException({ code, message });

/** The value, or 404 when there is none (`null`, `undefined` or any other falsy value). */
export function orNotFound<T>(value: T, message: string, code = 'NOT_FOUND'): NonNullable<T> {
  if (!value) throw notFound(message, code);
  return value;
}

/** 409 `PROJECT_CLOSED`: fieldwork is over. */
export const projectClosed = (message = 'This project is closed: fieldwork is over') =>
  new ConflictException({ code: 'PROJECT_CLOSED', message });

/** 400 `BAD_FILTER`: the filter expression of a request does not parse (`message` says why). */
export const badFilter = (message: string) =>
  new BadRequestException({ code: 'BAD_FILTER', message });

/** 429 with the given body (its `code` and `message`, and whatever else the client is sent). */
export const tooManyRequests = (
  body: { code: string; message: string } & Record<string, unknown>,
) => new HttpException(body, HttpStatus.TOO_MANY_REQUESTS);

/** Throws 429 when `over` holds: a counter went past its limit. */
export function limitOrThrow(
  over: boolean,
  body: { code: string; message: string } & Record<string, unknown>,
): void {
  if (over) throw tooManyRequests(body);
}
