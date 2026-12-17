import globals from "globals"
import { defineConfig } from "eslint/config"

export default defineConfig([
  { basePath: import.meta.dirname, ignores: ["src-tauri"] },
  {
    basePath: import.meta.dirname,
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      globals: globals.node,
    },
  },
])
