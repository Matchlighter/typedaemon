# CLI & SSH

TypeDaemon runs inside a Docker container, but you edit apps and config outside it. Some commands only work inside the container. The `td` script in the config directory hides that split: it connects to the container over SSH, maps your current directory to the matching path inside, and runs the command there. Run it from anywhere in the config directory:

```sh
cd /config/typedaemon
./td --help
```

## Commands

| Command | What it does |
| --- | --- |
| `./td shell` | Open a shell inside the container, in the matching directory. |
| `./td exec <cmd...>` | Run any command inside the container. |
| `./td repl` | Open a Node REPL inside the running TypeDaemon process. `hypervisor` is available as a global. |
| `./td dev_env` | Regenerate the editor setup: `tsconfig.json`, type definitions and the app registry. TypeDaemon also does this at startup when its version changed. |
| `./td hold [app]` | Keep source and config changes from restarting an app, or all apps (see [Hot reload](./apps-and-config#hot-reload)). |
| `./td resume [app]` | End a hold. Apps that changed meanwhile restart once. |
| `./td delete <app>` | Remove everything a removed app left behind: auto-cleaned entities, persisted data, logs. |
| `./td clean` | Like `delete`, for every app that is no longer in the config. |
| `./td yarn ...` | Run `yarn` in the current directory, for example in an app with its own `package.json`. |
| `./td patch-package ...` | Run `patch-package` in the current directory. |

`delete` and `clean` ask for confirmation unless given `--yes`. Both talk to the running TypeDaemon process, and both refuse apps that are still configured. The dashboard can do the same cleanup (see [Admin dashboard](./dashboard#cleaning-up-removed-apps)).

## How `td` connects

The container runs an SSH server on port `7722`. It only accepts key logins as `root`, using the key in `.typedaemon/connection_key`, which only the owner of the config directory can read. `td` reads `.typedaemon/connection_params` and tries these routes in order, using the first that works:

1. **Local socket** (`.typedaemon/ssh_sock`): used automatically when `td` runs on the machine that hosts the container. It needs `socat`.
2. **Direct TCP**: publish port `7722`. The add-on has this port disabled until you set a host port for it in the add-on's **Network** settings; once set, the add-on writes `TD_SSH_HOST_DETECTED=<host LAN IP>:<port>` to `connection_params` on start. With plain Docker, or if that address isn't reachable from your machine, set `TD_SSH_HOST=host:port` in the environment or in `connection_params`; it takes precedence.
3. **[tailcat](https://github.com/tailscale/tailcat)**: remote access with no open port. Turn on the add-on's `tailcat` option and restart the add-on (with plain Docker, set `TYPEDAEMON_TAILCAT=true`). TypeDaemon then generates a key and writes the tunnel address to `connection_params` as `TD_TAILCAT_ADDR`. `td` needs the `tailcat` binary on your `PATH` or in `.typedaemon/bin`.

If no route works, `td` prints each one it tried and why it failed.

::: warning
Anyone who has the tailcat address can reach the SSH server. They still need the login key, but treat the address as a secret.
:::

To report a vulnerability, see the [security policy](https://github.com/Matchlighter/typedaemon/blob/master/SECURITY.md).

### Using `td` from another machine

Copy the `td` script, the `.typedaemon/bin/` directory (`td` uses the `mappath.py` helper in it), `.typedaemon/connection_params` and `.typedaemon/connection_key` to the other machine, keeping the same layout. Then set up TCP or tailcat as above. TypeDaemon only rewrites the `TD_CONNECTION_MODE`, `TD_SSH_HOST_DETECTED` and `TD_TAILCAT_ADDR` lines of `connection_params`, so lines you add, such as `TD_SSH_HOST`, are kept.

The same SSH server can be used for remote development inside the container.

## Edge builds

The *TypeDaemon (edge)* add-on runs the latest code from the `master` branch. It doesn't update on its own: run `docker pull ghcr.io/matchlighter/typedaemon:edge` on the host and restart the add-on.
