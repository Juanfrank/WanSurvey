import { ForbiddenException } from '@nestjs/common';
import type { InterviewsTx } from '../interviews/interviews-repo.js';

/**
 * Refuses anything a device marked lost or revoked sends or asks for (security audit M10). The
 * device reads the code, deletes what it keeps for offline work and signs out; the server must
 * not take its work meanwhile (its person may not be the one holding it).
 */
export async function refuseRevokedDevice(t: InterviewsTx, deviceId: string): Promise<void> {
  if (await t.deviceRevokedAt(deviceId))
    throw new ForbiddenException({
      code: 'DEVICE_REVOKED',
      message: 'This device was marked lost: it can no longer send or receive work',
    });
}
