import { PrismaAdapter } from "@auth/prisma-adapter";
import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { z } from "zod";

import { db } from "@/lib/db";
import { verifyPasswordCredentials } from "@/lib/password-auth";
import { consumeSignInGrant } from "@/lib/two-factor";
import { log } from "@/lib/log";

const credentialsSchema = z.object({
  username: z.string().trim().min(1).max(320),
  password: z.string().min(1).max(200),
});
const grantSchema = z.object({ grant: z.string().min(32).max(128) });

export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter: PrismaAdapter(db),
  // A week, renewed at most daily while in use: a cookie taken from a browser stops working a week
  // after its last use, and "Sign out of all browsers" in Settings ends every one at once.
  session: { strategy: "jwt", maxAge: 7 * 24 * 60 * 60, updateAge: 24 * 60 * 60 },
  pages: { signIn: "/auth/signin" },
  providers: [
    Credentials({
      name: "Wallaby account",
      credentials: {
        username: { label: "Username or email", type: "text" },
        password: { label: "Password", type: "password" },
        grant: { label: "One-time sign-in grant", type: "text" },
      },
      async authorize(rawCredentials, request) {
        const parsedGrant = grantSchema.safeParse(rawCredentials);
        if (parsedGrant.success) {
          const user = await consumeSignInGrant(parsedGrant.data.grant);
          if (!user) return null;
          return { id: user.id, name: user.name ?? user.username, email: user.email, role: user.role, sessionVersion: user.sessionVersion };
        }
        const parsed = credentialsSchema.safeParse(rawCredentials);
        if (!parsed.success) return null;

        const verification = await verifyPasswordCredentials(parsed.data.username, parsed.data.password, request.headers);
        if (verification.status !== "authenticated" || verification.user.twoFactorMethod !== "NONE") return null;
        const user = verification.user;
        return { id: user.id, name: user.name ?? user.username, email: user.email, role: user.role, sessionVersion: user.sessionVersion };
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        token.role = user.role;
        token.sessionVersion = user.sessionVersion;
      } else if (typeof token.id === "string") {
        const account = await db.user.findUnique({ where: { id: token.id }, select: { role: true, sessionVersion: true } });
        if (!account || account.sessionVersion !== token.sessionVersion) {
          delete token.id;
          delete token.role;
          delete token.sessionVersion;
        } else {
          token.role = account.role;
        }
      }
      return token;
    },
    session({ session, token }) {
      if (session.user) {
        session.user.id = token.id as string;
        session.user.role = token.role as "USER" | "ADMIN";
      }
      return session;
    },
  },
  logger: {
    error(error) {
      const errorType = "type" in error && typeof error.type === "string" ? error.type : error.name;
      const expected = errorType === "CredentialsSignin";
      if (expected) log("warn", "auth.credentials_rejected", { errorType, message: "Credentials were rejected" });
      else log("error", "auth.error", { errorType, message: "Authentication failed unexpectedly" }, error);
    },
  },
});
