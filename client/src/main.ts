import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import { createApp } from "vue";
import App from "./App.vue";
import { createAppRouter } from "./router";
import "./styles/tokens.css";
import "./styles/base.css";

createApp(App).use(createAppRouter()).mount("#app");
