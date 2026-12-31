# A product on this computer

`vulcan app` installs, starts, stops and updates a product on the computer it runs on, from the
product's own GitHub releases (vulcan#136, PANT-4453). Its makers use the same package as
everybody else, and each action leaves evidence for the [install test](install-test.md).

```sh
vulcan app install mdostal/gigradar      # newest release package for this system
vulcan app start gigradar                # by its local name once installed
vulcan app stop gigradar
vulcan app update gigradar --data-dir ~/.local/share/gigradar
vulcan app record gigradar --clean-system --tester me > 2026-12-30-linux.yaml
```

A product is `<owner/repo>`, or its local name once it is installed. The local name is the repo
name in lowercase; `--name` picks another (a second install: `--name gigradar-2`). Linux and
macOS only for now; Windows comes later.

## What each action does

| Action    | Linux                                                                                                                                                                                                                                                             | macOS                                                                                                                                                                                                            |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `install` | The newest release's AppImage for this arch to `~/Applications/<name>.AppImage`, with a desktop entry `vulcan-<name>.desktop`. With no AppImage, its `.deb` through `sudo -n dpkg -i` (it never prompts; without passwordless sudo it prints the command to run). | The newest release's `.dmg` for this arch (or a universal one): mounted read-only, its `.app` copied with `ditto` to `/Applications`, or `~/Applications` when that is not writable (`--dest` picks the folder). |
| `start`   | `gtk-launch <desktop id>`                                                                                                                                                                                                                                         | `open -a <app>`                                                                                                                                                                                                  |
| `stop`    | `kill -TERM` to the pid the app wrote to the [local-names](local-names.md) list, else `pkill -TERM -f` on the installed file                                                                                                                                      | `osascript -e 'quit app "<App>"'`                                                                                                                                                                                |
| `update`  | The newest release over the installed one, the same way as `install`.                                                                                                                                                                                             | The same; the old bundle is removed first and the new one goes to the same folder.                                                                                                                               |

- **No port is assumed.** `start` waits up to `--wait` ms (default 5000) to see the product
  running. When the product wrote itself to the local-names list, it reports
  `http://<name>.localhost`; it never guesses a port.
- **`update` never touches the data folder** (vulcan#64): nothing it runs names it. A running
  product is stopped first and started again after. With `--data-dir <dir>` it checksums the
  folder before and after (sha256 over every file's sha256 and relative path, sorted) and fails
  when the two differ. The same tag as installed is "up to date" and changes nothing.
- A second `install` of an installed product is refused: use `update`.

## Evidence

Each action appends one JSON line to `${VULCAN_HOME:-~/.vulcan}/apps/<name>/evidence.jsonl`:
the action, time, platform, version (and `from_version` on update), package, `ok`, `why` on a
failure, the install-test `steps` it proved (`install`, `first_start`, `local_name`, `update`,
`data_unchanged`) and every command it ran with its exit code. What is installed and where is in
`installed.json` next to it.

`vulcan app record <product>` prints a draft install-test record (the fields of
`templates/install-test/record.yaml`) from that evidence. Steps no action checked
(`login_start`, `single_instance`, `no_fixed_port`, `finds_others`, `version_shown`,
`uninstall`, and `first_start`'s "own window, no terminal") stay empty for the tester to fill
in. `clean_system` is `false` unless `--clean-system` says so: Vulcan cannot tell whether the
system is clean. Save the result as `.pHive/install-tests/<date>-<platform>.yaml` in the
product's repo, as [the install test](install-test.md#the-record) describes.

## Tests

`test/app.test.mjs` runs every action with a fake runner and a temp home: nothing is downloaded
or installed, in CI or on a build machine.
