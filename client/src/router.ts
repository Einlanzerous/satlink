import { createRouter, createWebHistory, type RouterHistory } from "vue-router";
import { LINKED_PAGES, NAV_ITEMS } from "./nav";

// A board is a placeholder until its data exists; the route table is the nav table so the
// two cannot drift. Boards that are built are listed here and nowhere else. Each loads on
// demand so the practices matrix and the charts stay out of the entry chunk.
const BUILT = {
  overview: () => import("./views/OverviewBoard.vue"),
  services: () => import("./views/ServicesBoard.vue"),
  practices: () => import("./views/PracticesBoard.vue"),
};

const RELOADED = "satlink:chunk-reload:";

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
          meta: { title: item.label },
        };
      }),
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

  // target fetches the new index; the window.name flag survives that load and stops a broken chunk
  // looping.
  router.onError((error, to) => {
    const stale = /dynamically imported module|Importing a module script failed/i.test(
      String(error?.message),
    );
    if (!stale || window.name === RELOADED + to.fullPath) return;
    window.name = RELOADED + to.fullPath;
    location.assign(to.fullPath);
  });
  return router;
}
