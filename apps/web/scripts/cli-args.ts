import { resolve } from "node:path";

export function parseCliArgs(values = process.argv.slice(2)): { positionals: string[]; flags: Set<string>; options: Map<string, string> } {
  const positionals: string[] = [];
  const flags = new Set<string>();
  const options = new Map<string, string>();
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (!value.startsWith("--")) { positionals.push(value); continue; }
    const separator = value.indexOf("=");
    if (separator > 2) { options.set(value.slice(2, separator), value.slice(separator + 1)); continue; }
    const name = value.slice(2);
    const next = values[index + 1];
    if (next && !next.startsWith("--")) { options.set(name, next); index += 1; }
    else flags.add(name);
  }
  return { positionals, flags, options };
}

export function cliBoolean(args: ReturnType<typeof parseCliArgs>, name: string): boolean {
  if (args.flags.has(name)) return true;
  const value = args.options.get(name)?.trim().toLowerCase();
  return value !== undefined && ["1", "true", "yes", "on"].includes(value);
}

/** Resolves a path argument against the directory npm was run from, so workspace scripts accept paths relative to the caller. */
export function invocationPath(path: string): string {
  return resolve(process.env.INIT_CWD ?? process.cwd(), path);
}
