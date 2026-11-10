import { createRouter, createWebHistory, type RouterHistory } from "vue-router";
import NotWired from "./components/NotWired.vue";
import { NAV_ITEMS } from "./nav";
import OverviewBoard from "./views/OverviewBoard.vue";
import PracticesBoard from "./views/PracticesBoard.vue";
import ServiceBoard from "./views/ServiceBoard.vue";

// A board is a placeholder until its data exists; the route table is the nav table so the
// two cannot drift. Boards that are built are listed here and nowhere else.
const BUILT = { overview: OverviewBoard, practices: PracticesBoard };

export function createAppRouter(history: RouterHistory = createWebHistory()) {
  return createRouter({
    history,
    routes: [
      ...NAV_ITEMS.map((item) => {
        const built = BUILT[item.name as keyof typeof BUILT];
        return {
          name: item.name,
          path: item.path,
          component: built ?? NotWired,
          props: built === undefined ? { board: item.label } : false,
          meta: { title: item.label },
        };
      }),
      // The drill-down is not a nav item: it is reached from an Overview row. The name is a param,
      // validated by the board before it is used.
      {
        name: "service",
        path: "/services/:name",
        component: ServiceBoard,
        meta: { title: "Service" },
      },
    ],
  });
}
