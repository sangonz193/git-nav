import { defineConfig } from "eslint/config"

export default defineConfig({
  basePath: import.meta.dirname,
  files: ["bin/**/*.js"],
  languageOptions: {
    globals: {
      console: "readonly",
      process: "readonly",
    },
  },
  rules: {
    "no-undef": "error",
    "no-unused-vars": "error",
  },
})
