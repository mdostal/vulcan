# The install test

The install test is how a product proves it is [installed](installed.md). Somebody (a person or
an agent) installs the released package on a clean system, uses it the way an ordinary person
would, updates it, uninstalls it, and writes down what happened. The dated record is the
evidence `vulcan installed` reads.

## Where it runs

On a **clean system**: no toolchain (no Node, Rust, Python or Xcode installed for this), no
earlier copy of the product, no data from a dev setup. A fresh VM or a new user account is
enough. Run it once on Linux and once on macOS; Windows comes later.

## Linux package checks

Build on the oldest supported Linux base. Start with an empty bundle directory and
freshly staged resources so files from older builds cannot ship. Give bundled runtimes
product-specific executable names. Inspect the package file list for collisions such as
`/usr/bin/node` and repeat the install on a separate machine with Node already installed.

## Steps

Use the package from the product's own GitHub release, never a local build.

1. **install:** install the release package for this platform.
2. **first_start:** start it from the app menu icon. It opens in its own window. No terminal
   opens, and nothing asks for a toolchain. Wait for startup helpers to exit, then interact
   with the page in the real window. A blank page or a stopped local server fails this step.
3. **login_start:** turn on "start at login", log out and back in. It is running in the
   background.
4. **single_instance:** open it a second time. The first window comes forward and no second
   copy starts.
5. **no_fixed_port:** start it while the port it used to hold is taken. It still starts.
6. **local_name:** open it by its local name (vulcan#134).
7. **finds_others:** with another product running, it finds it. With none running, it still
   works (vulcan#135).
8. **version_shown:** its settings show the installed version, the newest version and the
   last update result.
9. **update:** uninstall, install the version before (`from_version`), use it so it has data,
   note a checksum of its data folder, then update to the version under test through its own
   update channel (vulcan#64).
10. **uninstall:** uninstall it.
11. **data_unchanged:** the data folder's checksum is the same after the update and after the
    uninstall.

A checksum of the data folder, for step 11:

```sh
# Linux and macOS
find "$DATA_DIR" -type f -print0 | sort -z | xargs -0 shasum -a 256 | shasum -a 256
```

## The record

`vulcan app install|start|stop|update` leaves evidence for several steps, and
`vulcan app record` drafts a record from it (see [a product on this computer](app.md)).

Copy `templates/install-test/record.yaml` (in vulcan) to
`.pHive/install-tests/<YYYY-MM-DD>-<platform>.yaml` in the product's repo, fill it in and commit
it to the working branch. Each step is `pass` or `fail`; leave a step out only when it did not
run. Vulcan counts a record only when `date` (`YYYY-MM-DD`), `platform` (`linux`, `macos` or
`windows`), `clean_system: true` and `version` are set, and reads only the newest record per
platform. An update needs a distinct `from_version` to pass.

```yaml
date: '2026-12-30'
platform: linux
system: Ubuntu 24.04, fresh VM
clean_system: true
tester: pantheon-build-hive
version: 1.4.0
from_version: 1.3.0
package: gigradar_1.4.0_amd64.AppImage
steps:
  install: pass
  first_start: pass
  login_start: pass
  single_instance: pass
  no_fixed_port: pass
  local_name: pass
  finds_others: pass
  version_shown: pass
  update: pass
  uninstall: pass
  data_unchanged: pass
```

Keep old records: they are the history. A new release does not void the last record, but a new
record is due when a release changes how the product installs, starts or updates.
