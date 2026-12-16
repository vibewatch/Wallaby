export type AdministratorInput = { username: string; password: string; email?: string };

/** The minimum length of every password: setup, change, reset, and administrator-set. */
export const passwordMinimumLength = 16;
/** bcrypt reads only the first 72 bytes, so longer passwords would be silently cut. */
export const passwordMaximumBytes = 72;

/** One rule for every password an account can be given; null when [password] is acceptable. */
export function passwordIssue(password: string): string | null {
  if (password.length < passwordMinimumLength) return `Choose a password of at least ${passwordMinimumLength} characters.`;
  if (Buffer.byteLength(password) > passwordMaximumBytes) return `Choose a password of at most ${passwordMaximumBytes} bytes.`;
  return null;
}

/** The same rules for the setup page and the bootstrap command. */
export function administratorIssues(input: AdministratorInput): { field: "username" | "password" | "email"; message: string } | null {
  if (!/^[a-z0-9][a-z0-9._-]{2,49}$/.test(input.username)) return { field: "username", message: "Choose a username of 3 to 50 lowercase letters, digits, dots, dashes, or underscores, starting with a letter or digit." };
  const password = passwordIssue(input.password);
  if (password) return { field: "password", message: password };
  if (input.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) return { field: "email", message: "Enter a valid email address, or leave it empty." };
  return null;
}
