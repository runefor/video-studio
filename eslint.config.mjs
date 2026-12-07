import js from "@eslint/js";
import globals from "globals";

export default [
  { ignores: ["out/**", "node_modules/**", ".agents/**", ".claude/**", ".venv*/**"] },
  {
    ...js.configs.recommended,
    files: ["src/**/*.mjs", "scripts/**/*.mjs"],
    languageOptions: {globals: globals.node},
  },
];
