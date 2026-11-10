import { createRouter, createWebHistory, type RouterHistory } from "vue-router";
import NotWired from "./components/NotWired.vue";
import { NAV_ITEMS } from "./nav";

// Every board is a placeholder until its data exists; the route table is the
// nav table so the two cannot drift.
export function createAppRouter(history: RouterHistory = createWebHistory()) {
  return createRouter({
    history,
    routes: NAV_ITEMS.map((item) => ({
      name: item.name,
      path: item.path,
      component: NotWired,
      props: { board: item.label },
      meta: { title: item.label },
    })),
  });
}
