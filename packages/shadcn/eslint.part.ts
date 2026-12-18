import globals from "globals"
import reactHooks from "eslint-plugin-react-hooks"
import reactRefresh from "eslint-plugin-react-refresh"
import { defineConfig } from "eslint/config"

export default defineConfig({
  basePath: import.meta.dirname,
  files: ["**/*.{ts,tsx}"],
  extends: [
    reactHooks.configs.flat.recommended,
    {
      ...reactRefresh.configs.vite,
      rules: {
        "react-refresh/only-export-components": "off",
      },
    },
  ],
  languageOptions: {
    globals: globals.browser,
  },
})
