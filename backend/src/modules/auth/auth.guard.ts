import { AppError } from '../../errors/app-error.js'
import type { UserRole } from './auth.types.js'

export function assertRole(actualRole: UserRole, requiredRole: UserRole) {
  if (actualRole !== requiredRole) throw new AppError(403, 'FORBIDDEN', 'You do not have permission to perform this action.')
}
