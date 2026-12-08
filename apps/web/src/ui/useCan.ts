import {
  roleHasPermission,
  grantReaches,
  type Permission,
  type ProjectGrant,
  type Role,
} from '@wansurvey/schema';
import { useMe } from '../routes/AppLayout.js';

/** Whether the signed-in member holds a permission for a project (tenant-wide or scoped). */
export function useCan(permission: Permission, projectId: string | null): boolean {
  const me = useMe();
  return !!me.data?.memberships.some(
    (m) =>
      (m.permissions
        ? m.permissions.includes(permission)
        : roleHasPermission(m.role as Role, permission)) &&
      grantReaches(m as ProjectGrant, projectId),
  );
}
