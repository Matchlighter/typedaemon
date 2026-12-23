import chalk from "chalk";
import { CommandModule } from "yargs";

import { controlRequest } from "../common/control_socket";

export default {
    command: "hold [app]",
    describe: "Stop source and config changes from restarting an app (or all apps) until `resume`",
    builder: y => y.positional('app', { string: true, desc: "App id. Omit to hold all apps" }),
    handler: async (argv) => {
        const id = argv.app as string | undefined;
        await controlRequest(argv.config as string, "apps.hold", { id });
        console.log(chalk`{green Holding restarts of ${id ? `'${id}'` : "all apps"}}. Run {bold td resume${id ? ` ${id}` : ""}} when done`);
    },
} as CommandModule
