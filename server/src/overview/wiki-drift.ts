import {
  readBlocks,
  WIKI_IMAGE,
  WIKI_PORT,
  WIKI_SERVICE,
} from "../collector/collectors/probe-docker/targets.js";

// The mount that makes a service's nginx listen where its conf says.
const CONF_MOUNT = /^(.+):\/etc\/nginx\/conf\.d\/default\.conf(?::ro)?$/;

/** The conf path (relative to the compose file) the wiki block mounts, or null. */
export function wikiConfPath(compose: string): string | null {
  const block = readBlocks(compose).find((b) => b.name === WIKI_SERVICE);
  for (const v of block?.volumes ?? []) {
    const m = CONF_MOUNT.exec(v);
    if (m) return m[1]!;
  }
  return null;
}

/**
 * Drift of the wiki's hard-coded service name, image and port (derive code) from the compose
 * block and the nginx conf it mounts: one message per mismatch, empty when they agree. `conf` is
 * the mounted file's text, null when it could not be read. A line scan like the rest of this
 * folder: a conf this cannot read is a failure, never a pass.
 */
export function checkWikiBlock(compose: string, conf: string | null): string[] {
  const block = readBlocks(compose).find((b) => b.name === WIKI_SERVICE);
  if (!block) return [`compose has no service named ${WIKI_SERVICE}`];
  const problems: string[] = [];
  if (block.image !== WIKI_IMAGE) {
    problems.push(`compose ${WIKI_SERVICE} image is ${block.image ?? "unset"}, not ${WIKI_IMAGE}`);
  }
  if (wikiConfPath(compose) === null) {
    problems.push(`compose ${WIKI_SERVICE} mounts no nginx conf at /etc/nginx/conf.d/default.conf`);
  } else if (conf === null) {
    problems.push("the wiki nginx conf named by compose could not be read");
  } else {
    const ports = [...conf.matchAll(/^\s*listen\s+(\d+)\s*;/gm)].map((m) => Number(m[1]));
    if (ports.length !== 1 || ports[0] !== WIKI_PORT) {
      problems.push(
        `nginx conf listens on ${ports.length === 0 ? "nothing readable" : ports.join(", ")}, derive code says ${WIKI_PORT}`,
      );
    }
  }
  return problems;
}
