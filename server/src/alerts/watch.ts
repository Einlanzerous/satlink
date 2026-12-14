// Which services can open an alert, and from which readings (SATL-183, SATL-9 ruling: HTTP checks
// plus container health). Pure, so the rule is tested without a compose file.

export type Source = "probe" | "reach" | "container";

export interface Watched {
  /** The compose service name, which is also its container and probe target name. */
  subject: string;
  sources: readonly Source[];
}

/**
 * Every long-running service of the compose file: its container healthcheck, plus its /healthz
 * probe or reachability check where there is one. One entry per name, so a service failing both
 * ways is one alert. Dev services are never watched.
 */
export function watchList(
  services: readonly { name: string; oneShot: boolean }[],
  probeTargets: readonly { name: string; url: string | null }[],
  reachNames: readonly string[],
): Watched[] {
  const probed = new Set(probeTargets.filter((t) => t.url !== null).map((t) => t.name));
  const reached = new Set(reachNames);
  return services
    .filter((s) => !s.oneShot && !s.name.endsWith("-dev"))
    .map(({ name }) => {
      const sources: Source[] = [];
      if (probed.has(name)) sources.push("probe");
      if (reached.has(name)) sources.push("reach");
      sources.push("container");
      return { subject: name, sources };
    })
    .sort((a, b) => a.subject.localeCompare(b.subject));
}
