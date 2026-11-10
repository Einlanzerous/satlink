import { createApp, h } from "vue";
import { appTitle } from "./app";

// A bare render function, not a component: the app shell is SATL-14.
createApp({ render: () => h("main", appTitle) }).mount("#app");
