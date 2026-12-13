export type AdministratorInput = { username: string; password: string; email?: string };

/** The same rules for the setup page and the bootstrap command. */
export function administratorIssues(input: AdministratorInput): { field: "username" | "password" | "email"; message: string } | null {
  if (!/^[a-z0-9][a-z0-9._-]{2,49}$/.test(input.username)) return { field: "username", message: "Choose a username of 3 to 50 lowercase letters, digits, dots, dashes, or underscores, starting with a letter or digit." };
  if (input.password.length < 16) return { field: "password", message: "Choose a password of at least 16 characters." };
  if (Buffer.byteLength(input.password) > 72) return { field: "password", message: "Choose a password of at most 72 bytes." };
  if (input.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) return { field: "email", message: "Enter a valid email address, or leave it empty." };
  return null;
}
