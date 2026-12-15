import { createHash } from "node:crypto";

/** The SHA-256 of `value` as lowercase hex. */
export function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}
