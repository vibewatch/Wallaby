import { hash } from "bcryptjs";
import { PrismaClient } from "@prisma/client";

import { administratorIssues } from "../lib/administrator";

const prisma = new PrismaClient();

async function main() {
  const username = process.env.BOOTSTRAP_ADMIN_USERNAME?.trim() || "admin";
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD ?? "";
  const issue = administratorIssues({ username, password });
  if (issue) throw new Error(`BOOTSTRAP_ADMIN_${issue.field.toUpperCase()}: ${issue.message}`);
  const passwordHash = await hash(password, 12);
  const created = await prisma.$transaction(async (transaction) => {
    if (await transaction.user.count({ where: { role: "ADMIN" } })) return false;
    if (await transaction.user.findUnique({ where: { username } })) {
      throw new Error("The bootstrap username belongs to an existing account; it was not modified");
    }
    await transaction.user.create({
      data: { username, name: "Administrator", passwordHash, role: "ADMIN", preference: { create: {} } },
    });
    await transaction.instanceConfiguration.upsert({ where: { id: "default" }, create: { id: "default" }, update: { setupCodeHash: null, setupCodeExpiresAt: null } });
    return true;
  });
  console.log(created ? "Administrator created." : "An administrator already exists; no account was changed.");
}

void main()
  .catch((error: unknown) => {
    console.error(error instanceof Error && (error.message.startsWith("BOOTSTRAP_") || error.message.startsWith("The bootstrap"))
      ? error.message
      : "Administrator bootstrap failed; inspect database availability and migrations.");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
