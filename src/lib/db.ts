import { PrismaClient } from "@prisma/client";

const createClient = () =>
  new PrismaClient({
    // BigInt cannot go into a JSON answer; the sync asks for it by name.
    omit: { folder: { uidValidity: true, highestModSeq: true } },
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

const globalForPrisma = globalThis as unknown as {
  prisma: ReturnType<typeof createClient> | undefined;
};

export const prisma = globalForPrisma.prisma ?? createClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}

export default prisma;
