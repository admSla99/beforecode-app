// Where the files of the app are.
import { isAbsolute, join } from "node:path";

/** userConfigDir is the config directory of the user on each system. */
export function userConfigDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string {
  switch (platform) {
    case "win32":
      if (!env.APPDATA) throw new Error("%APPDATA% is not defined");
      return env.APPDATA;
    case "darwin":
      return join(home, "Library", "Application Support");
    default:
      if (!env.XDG_CONFIG_HOME) return join(home, ".config");
      if (!isAbsolute(env.XDG_CONFIG_HOME)) throw new Error("the path in $XDG_CONFIG_HOME is relative");
      return env.XDG_CONFIG_HOME;
  }
}
