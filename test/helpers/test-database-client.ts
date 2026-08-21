import { PrismaClient } from '@prisma/client'

export const createHsdTestPrismaClient = (testDatabaseUrl: string) => new PrismaClient({
  datasources: { db: { url: testDatabaseUrl } },
})
