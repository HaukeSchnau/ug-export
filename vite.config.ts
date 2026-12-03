import { Preset } from "@schnau/oxlint";
import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
  fmt: {
    ignorePatterns: ["exports", "node_modules", "result"],
    sortPackageJson: {},
  },
  lint: {
    extends: [Preset.base(), Preset.effect()],
    ignorePatterns: [...Preset.ignorePatterns, "exports", "node_modules", "result"],
  },
});
