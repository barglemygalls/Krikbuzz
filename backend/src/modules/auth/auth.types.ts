export type UserRole = 'fan' | 'admin'

export interface UserRecord {
  id: string
  name: string
  email: string
  passwordHash: string
  role: UserRole
  active: boolean
}

export interface PublicUser {
  id: string
  name: string
  email: string
  role: UserRole
}

export interface UserRepository {
  findByEmail(email: string): Promise<UserRecord | null>
  findById(id: string): Promise<UserRecord | null>
  create(input: { name: string; email: string; passwordHash: string }): Promise<UserRecord>
}

export interface AuthService {
  signup(input: { name: string; email: string; password: string }): Promise<PublicUser>
  login(input: { email: string; password: string }): Promise<PublicUser>
  findById(id: string): Promise<PublicUser | null>
}
