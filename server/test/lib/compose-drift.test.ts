import { describe, expect, test } from "bun:test";

import { composeDrift } from "../../src/alerts/compose-drift";
import repos from "../../src/practices/repos.json";
import targets from "../../src/collector/collectors/probe-docker/targets.json";
import watch from "../../src/alerts/watch.json";
import type { Watched } from "../../src/alerts/watch";

const compose = `services:
  web:
    image: ghcr.io/einlanzerous/web:\${TAG:-latest}
    restart: unless-stopped
  db:
    image: postgres:16
    restart: unless-stopped
  init:
    image: busybox
    restart: "no"
networks:
  default: {}
`;

const base = {
  compose,
  watch: [
    { subject: "db", sources: ["container"] },
    { subject: "web", sources: ["probe", "container"] },
  ] as Watched[],
  repoNames: ["web"],
  targets: [{ name: "web", url: "http://web:80/healthz" }],
  reachNames: [],
};

describe("compose drift (SATL-195)", () => {
  test("no difference means no problem; a one-shot is not watched", () => {
    expect(composeDrift(base)).toEqual([]);
  });

  test("a service compose runs that the list lacks is named", () => {
    expect(composeDrift({ ...base, watch: base.watch.slice(1) })).toEqual(["watch.json lacks db"]);
  });

  test("a service the list names and compose dropped is named", () => {
    const watch = [...base.watch, { subject: "gone", sources: ["container"] }] as Watched[];
    expect(composeDrift({ ...base, watch })).toEqual([
      "watch.json names gone, which compose no longer runs",
    ]);
  });

  test("a changed reading of a service is named", () => {
    const watch = [base.watch[0]!, { subject: "web", sources: ["container"] }] as Watched[];
    expect(composeDrift({ ...base, watch })).toEqual(["watch.json reads web differently"]);
  });

  test("a first-party image whose repo is not on the board is named", () => {
    expect(composeDrift({ ...base, repoNames: [] })).toEqual([
      "repos.json lacks first-party repo web",
    ]);
  });

  test("the checked-in files agree with each other", () => {
    const names = new Set(watch.map((w) => w.subject));
    for (const t of targets) if (t.url !== null) expect(names.has(t.name)).toBe(true);
    expect(repos.count).toBe(repos.repos.length);
  });
});
