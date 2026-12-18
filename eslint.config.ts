import { fileURLToPath } from "node:url"
import js from "@eslint/js"
import tseslint from "typescript-eslint"
import { defineConfig, includeIgnoreFile } from "eslint/config"
import desktop from "./apps/desktop/eslint.part.ts"
import site from "./apps/site/eslint.part.ts"
import app from "./packages/app/eslint.part.ts"
import cli from "./packages/cli/eslint.part.ts"
import shadcn from "./packages/shadcn/eslint.part.ts"

export default defineConfig([
  includeIgnoreFile(fileURLToPath(new URL(".gitignore", import.meta.url))),
  {
    files: ["**/*.{ts,tsx}"],
    extends: [js.configs.recommended, tseslint.configs.recommended],
  },
  desktop,
  site,
  app,
  cli,
  shadcn,
])
