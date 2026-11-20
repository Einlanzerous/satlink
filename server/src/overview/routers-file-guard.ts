import { readConfigRouters } from "./router-config.js";

export type GuardResult = { ok: true; routers: number } | { ok: false; cause: string };

// Runs before the verifier so a red run says which of "the file is not there", "we may not read
// it", "it is empty" or "it is not a routers file" happened: all of them exit 1 in the verifier,
// and only the last is about the table rather than the host. A torn read while the deploy rsync
// writes the file shows up as empty or unparseable, which is why those are named here.
// `read` is injected so the causes are testable without touching a real file.
export function guardRoutersFile(path: string, read: (path: string) => string): GuardResult {
  let text: string;
  try {
    text = read(path);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { ok: false, cause: `routers file is missing: ${path}` };
    if (code === "EACCES" || code === "EPERM") {
      return { ok: false, cause: `routers file is not readable by this user: ${path}` };
    }
    return { ok: false, cause: `routers file could not be read: ${path} (${code ?? "unknown"})` };
  }
  if (text.trim() === "") {
    return { ok: false, cause: `routers file is empty (a torn read during a deploy?): ${path}` };
  }
  try {
    const routers = readConfigRouters(text);
    if (routers.length === 0) {
      return {
        ok: false,
        cause: `routers file has no routers: is it the file-provider file? ${path}`,
      };
    }
    return { ok: true, routers: routers.length };
  } catch (err) {
    return { ok: false, cause: `routers file does not parse: ${(err as Error).message}` };
  }
}
