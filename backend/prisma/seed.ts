import { PrismaClient } from '@prisma/client'
import { loadConfig } from '../src/config.js'
import { hashPassword } from '../src/modules/auth/password.js'
import { createInningsState } from '../src/modules/cricket/scoring.js'

loadConfig()
const prisma = new PrismaClient()

async function main() {
  const sideA = await prisma.team.upsert({
    where: { id: 'demo-side-a' },
    update: { name: 'Northshore XI', shortName: 'NSX' },
    create: { id: 'demo-side-a', name: 'Northshore XI', shortName: 'NSX' },
  })
  const sideB = await prisma.team.upsert({
    where: { id: 'demo-side-b' },
    update: { name: 'Riverside XI', shortName: 'RVX' },
    create: { id: 'demo-side-b', name: 'Riverside XI', shortName: 'RVX' },
  })
  await prisma.match.upsert({
    where: { id: 'demo' },
    update: { title: 'Northshore XI vs Riverside XI', status: 'LIVE', isDemo: true, seriesName: 'Krikbuzz Demo Cup', format: 'T5', maxOvers: 5 },
    create: { id: 'demo', title: 'Northshore XI vs Riverside XI', status: 'LIVE', isDemo: true, seriesName: 'Krikbuzz Demo Cup', format: 'T5', maxOvers: 5 },
  })
  await prisma.matchTeam.upsert({
    where: { matchId_teamId: { matchId: 'demo', teamId: sideA.id } },
    update: { position: 0 },
    create: { matchId: 'demo', teamId: sideA.id, position: 0 },
  })

  const namesA = ['Arjun Mehta', 'Kabir Rao', 'Dev Malhotra', 'Ishaan Shah', 'Neel Kapoor', 'Rohan Das', 'Aarav Sen', 'Vihaan Bose', 'Kunal Iyer', 'Aditya Nair', 'Rehan Gill']
  const namesB = ['Sameer Khan', 'Yash Verma', 'Nikhil Sethi', 'Ayaan Patel', 'Samar Joshi', 'Dhruv Bhat', 'Manav Roy', 'Ritvik Lal', 'Vikram Dey', 'Om Prasad', 'Taran Gill']
  const battingA: string[] = []
  const battingB: string[] = []
  for (const [index, name] of namesA.entries()) {
    const id = `demo-a-${String(index + 1).padStart(2, '0')}`
    battingA.push(id)
    await prisma.player.upsert({ where: { id }, update: { name, teamId: sideA.id, battingOrder: index + 1 }, create: { id, name, teamId: sideA.id, battingOrder: index + 1 } })
  }
  for (const [index, name] of namesB.entries()) {
    const id = `demo-b-${String(index + 1).padStart(2, '0')}`
    battingB.push(id)
    await prisma.player.upsert({ where: { id }, update: { name, teamId: sideB.id, battingOrder: index + 1 }, create: { id, name, teamId: sideB.id, battingOrder: index + 1 } })
  }
  const inningsCount = await prisma.innings.count({ where: { matchId: 'demo' } })
  if (inningsCount === 0) {
    const state = createInningsState({ inningsNumber: 1, battingTeamId: sideA.id, bowlingTeamId: sideB.id, battingOrder: battingA, bowlingOrder: battingB, maxOvers: 5 })
    await prisma.innings.create({ data: { matchId: 'demo', number: 1, battingTeamId: sideA.id, scoreState: JSON.parse(JSON.stringify(state)) } })
  }
  await prisma.matchTeam.upsert({
    where: { matchId_teamId: { matchId: 'demo', teamId: sideB.id } },
    update: { position: 1 },
    create: { matchId: 'demo', teamId: sideB.id, position: 1 },
  })

  const adminEmail = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase()
  const adminPassword = process.env.SEED_ADMIN_PASSWORD
  if (adminEmail && adminPassword) {
    const name = process.env.SEED_ADMIN_NAME?.trim() || 'Krikbuzz Admin'
    const passwordHash = await hashPassword(adminPassword)
    await prisma.user.upsert({
      where: { email: adminEmail },
      update: { name, passwordHash, role: 'ADMIN', status: 'ACTIVE' },
      create: { name, email: adminEmail, passwordHash, role: 'ADMIN' },
    })
  }
}

try {
  await main()
  console.info('Seeded the explicitly labeled demo match.')
} finally {
  await prisma.$disconnect()
}
