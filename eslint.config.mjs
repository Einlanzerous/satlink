// Prettier owns layout, eslint owns correctness. `eslint-config-prettier` stays
// last so it switches off every rule that would answer a formatting question
// differently; otherwise `bun run format` and `eslint --fix` never converge.
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import pluginVue from "eslint-plugin-vue";
import prettier from "eslint-config-prettier";

export default tseslint.config(
  { ignores: ["**/node_modules/**", "**/dist/**"] },

  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...pluginVue.configs["flat/recommended"],

  {
    // `<script setup lang="ts">` is the only kind of script block in this repo.
    files: ["**/*.vue"],
    languageOptions: { parserOptions: { parser: tseslint.parser } },
    rules: {
      // The script block is TypeScript, and vue-tsc answers this properly.
      "no-undef": "off",
    },
  },

  {
    // The design calls its generic container Card; one word is the point.
    files: ["client/src/components/Card.vue"],
    rules: { "vue/multi-word-component-names": "off" },
  },

  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          ignoreRestSiblings: true,
        },
      ],
    },
  },

  // Must stay last: it disables the rules prettier already decides.
  prettier,
);
