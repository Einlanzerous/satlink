// The check functions `scanCell` looks up by `check.id` in the registry.
import type { CheckFn } from "../scan.js";
import { checkBaseImage } from "./base-image.js";
import { checkPlan } from "./plan.js";
import { checkPortfolio } from "./portfolio.js";
import { checkPrReviewer } from "./pr-reviewer.js";
import { checkRunner } from "./runner.js";
import { checkSemver } from "./semver.js";
import { checkWikiMap } from "./wiki-map.js";

export const CHECKS: Readonly<Record<string, CheckFn>> = {
  "pr-reviewer": checkPrReviewer,
  plan: checkPlan,
  "wiki-map": checkWikiMap,
  "portfolio-entry": checkPortfolio,
  "bare-semver": checkSemver,
  "base-image": checkBaseImage,
  runner: checkRunner,
};
