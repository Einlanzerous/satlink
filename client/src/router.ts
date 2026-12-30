import { createRouter, createWebHistory, type Router, type RouterHistory } from "vue-router";
import { installChunkRecovery } from "./chunk-recovery";
import { LINKED_PAGES, NAV_ITEMS } from "./nav";

// A board is a placeholder until its data exists; the route table is the nav table so the
// two cannot drift. Boards that are built are listed here and nowhere else. Each loads on
// demand so the practices matrix and the charts stay out of the entry chunk.
const BUILT = {
  overview: () => import("./views/OverviewBoard.vue"),
  services: () => import("./views/ServicesBoard.vue"),
  box: () => import("./views/BoxBoard.vue"),
  practices: () => import("./views/PracticesBoard.vue"),
  evals: () => import("./views/EvalsBoard.vue"),
  delivery: () => import("./views/DeliveryBoard.vue"),
  alerts: () => import("./views/AlertsBoard.vue"),
};

const recoveries = new WeakMap<Router, ReturnType<typeof installChunkRecovery>>();

/** Why a navigation is being held after a chunk failed to load, or null (chunk-recovery.ts). */
export const heldNavigation = (router: Router) => recoveries.get(router)?.stalled;

/** The path that failed to load again after its one load, or null (chunk-recovery.ts). */
export const blockedNavigation = (router: Router) => recoveries.get(router)?.blocked;

export function createAppRouter(history: RouterHistory = createWebHistory()) {
  const router = createRouter({
    history,
    routes: [
      ...[...NAV_ITEMS, ...LINKED_PAGES].map((item) => {
        const built = BUILT[item.name as keyof typeof BUILT];
        return {
          name: item.name,
          path: item.path,
          component: built ?? (() => import("./components/NotWired.vue")),
          props:
            built === undefined
              ? {
                  ticket: item.ticket,
                  related: LINKED_PAGES.filter((p) => item.related?.includes(p.name)),
                }
              : false,
          meta: { title: item.title ?? item.label },
        };
      }),
      // The design's Routing board is the Alerts board (its menu entry opens "Alerts and routing").
      { path: "/routing", redirect: "/alerts" },
      // The drill-down is not a nav item: it is reached from a row on the Overview or Services. The name is a param,
      // validated by the board before it is used.
      {
        name: "service",
        path: "/services/:name",
        component: () => import("./views/ServiceBoard.vue"),
        meta: { title: "Service", ownHeading: true },
      },
    ],
  });

  recoveries.set(router, installChunkRecovery(router));
  return router;
}
