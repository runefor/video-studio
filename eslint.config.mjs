import { config } from "@remotion/eslint-config-flat";

export default [
  { ignores: ["out/**", "node_modules/**", ".agents/**", ".claude/**", ".venv*/**", "scripts/**"] },
  ...config,
];
