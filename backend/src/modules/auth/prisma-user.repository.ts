import { PrismaClient } from '@prisma/client'
import type { UserRecord, UserRepository } from './auth.types.js'

function mapUser(user: { id: string; name: string; email: string; passwordHash: string; role: 'FAN' | 'ADMIN'; status: 'ACTIVE' | 'DISABLED' }): UserRecord {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    passwordHash: user.passwordHash,
    role: user.role.toLowerCase() as UserRecord['role'],
    active: user.status === 'ACTIVE',
  }
}

export class PrismaUserRepository implements UserRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findByEmail(email: string): Promise<UserRecord | null> {
    const user = await this.prisma.user.findUnique({ where: { email } })
    return user ? mapUser(user) : null
  }

  async findById(id: string): Promise<UserRecord | null> {
    const user = await this.prisma.user.findUnique({ where: { id } })
    return user ? mapUser(user) : null
  }

  async create(input: { name: string; email: string; passwordHash: string }): Promise<UserRecord> {
    return mapUser(await this.prisma.user.create({ data: { ...input, role: 'FAN' } }))
  }
}
