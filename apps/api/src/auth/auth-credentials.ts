import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';

// A real Argon2id hash, verified when the e-mail is unknown so timing does not reveal accounts.
let dummyHash: Promise<string> | null = null;

export function hashPassword(password: string): Promise<string> {
  return hash(password, { algorithm: 2 /* Argon2id */ });
}

export async function verifyPassword(hashed: string | null | undefined, password: string) {
  const target = hashed ?? (await (dummyHash ??= hashPassword('not-a-real-password')));
  const ok = await verify(target, password).catch(() => false);
  return ok && !!hashed;
}

export const invalidCredentials = () =>
  new UnauthorizedException({
    code: 'INVALID_CREDENTIALS',
    message: 'Invalid e-mail or password',
  });

export const linkInvalid = () =>
  new BadRequestException({ code: 'LINK_INVALID', message: 'Invalid or expired link' });
