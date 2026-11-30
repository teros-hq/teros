import { isEmailAddress } from '@teros/shared';
import type { IdentityService } from '../../auth/identity-service';
import type { UserService } from '../../auth/user-service';

export interface CreateAccountInput {
  displayName: string;
  email: string;
  password: string;
}

export interface CreatedAccount {
  userId: string;
  email: string;
  displayName: string;
}

export class CreateAccountError extends Error {
  constructor(
    readonly code: 'INVALID_INPUT' | 'EMAIL_EXISTS',
    message: string,
  ) {
    super(message);
  }
}

export const MIN_PASSWORD_LENGTH = 8;

export function readCreateAccountInput(data: unknown): CreateAccountInput {
  const input = (data ?? {}) as Record<string, unknown>;
  const displayName = typeof input.displayName === 'string' ? input.displayName.trim() : '';
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  const password = typeof input.password === 'string' ? input.password : '';
  if (!displayName) throw new CreateAccountError('INVALID_INPUT', 'A name is required.');
  if (!isEmailAddress(email)) throw new CreateAccountError('INVALID_INPUT', 'That email address is not valid.');
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new CreateAccountError('INVALID_INPUT', `The password needs at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  return { displayName, email, password };
}

export async function createAccountWithPassword(
  deps: {
    userService: Pick<UserService, 'emailExists' | 'createUser' | 'grantAccess'>;
    identityService: Pick<IdentityService, 'getByProvider' | 'createPasswordIdentity'>;
  },
  data: unknown,
): Promise<CreatedAccount> {
  const input = readCreateAccountInput(data);
  if ((await deps.userService.emailExists(input.email)) || (await deps.identityService.getByProvider('password', input.email))) {
    throw new CreateAccountError('EMAIL_EXISTS', 'There is already an account with that email.');
  }
  const user = await deps.userService.createUser({
    email: input.email,
    displayName: input.displayName,
    emailVerified: true,
    role: 'user',
  });
  await deps.identityService.createPasswordIdentity({ userId: user.userId, email: input.email, password: input.password });
  if (!user.accessGranted) await deps.userService.grantAccess(user.userId);
  return { userId: user.userId, email: user.profile.email, displayName: user.profile.displayName };
}
