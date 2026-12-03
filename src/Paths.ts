import { homedir } from "node:os";
import { join } from "node:path";
import * as Config from "effect/Config";

const xdg = (variable: string, fallback: string) =>
  Config.String(variable).pipe(
    Config.withDefault(join(homedir(), fallback)),
    Config.map((base) => join(base, "ug-export")),
  );

/** Holds `cookie`, the default Cookie header for signed-in requests. */
export const config = xdg("XDG_CONFIG_HOME", ".config");

/** Holds the Chrome profile that `ug-export chrome` starts. */
export const data = xdg("XDG_DATA_HOME", ".local/share");

/** Holds Ultimate Guitar's XTZ decoder. */
export const cache = xdg("XDG_CACHE_HOME", ".cache");

export * as Paths from "./Paths.ts";
