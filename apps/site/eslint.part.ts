import globals from "globals"
import reactHooks from "eslint-plugin-react-hooks"
import { defineConfig } from "eslint/config"

export default defineConfig({
  basePath: import.meta.dirname,
  files: ["**/*.{ts,tsx}"],
  extends: [reactHooks.configs.flat.recommended],
  languageOptions: {
    globals: globals.browser,
  },
})
