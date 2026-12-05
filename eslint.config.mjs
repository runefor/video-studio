import { config } from "@remotion/eslint-config-flat";

export default [
  { ignores: ["out/**", "node_modules/**", ".agents/**", ".claude/**", ".venv*/**"] },
  ...config,
  { files: ["scripts/**/*.mjs"], languageOptions: {globals: {process: "readonly", console: "readonly", URL: "readonly", Buffer: "readonly"}} },
];
