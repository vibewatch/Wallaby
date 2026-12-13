import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/**
 * Finds a repository-level file such as `node_modules/…` or
 * `packages/extractor-site-config/configs` from the web app. The app runs from
 * `apps/web` in the repository and `/app/apps/web` in the container, while
 * dependencies and shared packages sit at the workspace root above it, so the
 * path is looked up in the working directory and then each parent.
 */
export function workspacePath(...segments: string[]): string {
  const start = resolve(/* turbopackIgnore: true */ process.cwd());
  for (let directory = start; ; directory = dirname(directory)) {
    const candidate = join(directory, ...segments);
    if (existsSync(candidate)) return candidate;
    if (dirname(directory) === directory) return join(start, ...segments);
  }
}
