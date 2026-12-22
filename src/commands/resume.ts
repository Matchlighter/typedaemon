import chalk from "chalk";
import { CommandModule } from "yargs";

import { controlRequest } from "../common/control_socket";

interface ResumeResult {
    /** Apps that had changes and are restarting */
    restarted: string[];
    /** The given app is still held, by the hold on all apps */
    still_held: boolean;
}

export default {
    command: "resume [app]",
    describe: "End a `hold`, restarting the apps that changed meanwhile",
    builder: y => y.positional('app', { string: true, desc: "App id. Omit to end the hold on all apps (apps held by id stay held)" }),
    handler: async (argv) => {
        const id = argv.app as string | undefined;
        const { restarted, still_held } = await controlRequest<ResumeResult>(argv.config as string, "apps.resume", { id });
        if (still_held) {
            console.log(chalk`{yellow '${id}' is still held, because all apps are}. Run {bold td resume} to end that`);
        } else if (restarted.length) {
            console.log(chalk`{green Restarting} ${restarted.join(", ")}`);
        } else {
            console.log(chalk`{green Resumed}. No changes to apply`);
        }
    },
} as CommandModule
