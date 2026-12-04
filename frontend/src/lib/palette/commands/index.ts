import type { Cmd } from "../types";
import type { CmdSource, PaletteHost } from "../host";
import { roomCommands } from "./rooms";
import { channelCommands } from "./channels";
import { settingsCommands } from "./settings";
import { actionCommands } from "./actions";
import { pluginCommands } from "./plugins";

export const allSources: CmdSource[] = [
  roomCommands,
  channelCommands,
  settingsCommands,
  actionCommands,
  pluginCommands,
];

/** Concatenate every command source into the full catalog for one host. */
export function buildCatalog(host: PaletteHost): Cmd[] {
  return allSources.flatMap((source) => source(host));
}
