import { AppError } from '../../errors/app-error.js'
import type { AuthService, PublicUser, UserRecord, UserRepository } from './auth.types.js'
import { hashPassword, verifyPassword } from './password.js'

function toPublicUser(user: UserRecord): PublicUser {
  return { id: user.id, name: user.name, email: user.email, role: user.role }
}

export function createAuthService(repository: UserRepository): AuthService {
  let dummyHashPromise: Promise<string> | undefined
  return {
    async signup(input) {
      const email = input.email.trim().toLowerCase()
      if (await repository.findByEmail(email)) throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists.')
      const passwordHash = await hashPassword(input.password)
      const user = await repository.create({ name: input.name.trim(), email, passwordHash })
      return toPublicUser(user)
    },
    async login(input) {
      const email = input.email.trim().toLowerCase()
      const user = await repository.findByEmail(email)
      if (!user) {
        dummyHashPromise ??= hashPassword('not-a-real-account-password')
        await verifyPassword(input.password, await dummyHashPromise)
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.')
      }
      const valid = await verifyPassword(input.password, user.passwordHash)
      if (!valid || !user.active) throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.')
      return toPublicUser(user)
    },
    async findById(id) {
      const user = await repository.findById(id)
      return user?.active ? toPublicUser(user) : null
    },
  }
}
