# Work stops and UAT (PANT-4473)

A wording change should reach the working branch with a UAT entry. Only the work that depends on an owner decision waits.

Baseline must update known renders, preserve custom rules and existing checklist rows, and report stale managed rules in maintain. Test both a wording change and an architectural decision in story and ticket audits. Keep the audit read-only and independent of security and test gates. A checklist entry or a statement waiving approval must never count as an approval request. Publishing a message still needs a decision even if editing its text is easy.

Roll out through reviewed working-branch PRs. Votum and Human Review integration is deferred.

## Run the advisory check

```sh
"$MULTICA_CLI_PATH" issue get PANT-4473 --output json | vulcan check-decisions .pHive/epics/example/stories -
vulcan check-decisions story.yaml tickets.json
vulcan maintain owner/repo --decision-input .pHive/epics/example/stories --decision-input tickets.json --json
```

Pass YAML files or directories of YAML stories and a JSON ticket or array from Multica. The command prints JSON with the record count and findings. Findings are advisory. Malformed or empty input fails. It checks structured acceptance criteria and blocker fields, Markdown acceptance criteria and blocker sections, and blocked ticket titles and descriptions. Text matching is heuristic. Inspect the quoted line before acting.

On a blocked ticket use a standalone line such as `decision_kind: architecture` in the description, or set the field on the record or its metadata. Allowed values are `user-flow`, `architecture`, `data`, `direction`, `live-money`, `public`, `external-send` and `irreversible`. Include the question, recommendation and waiting ticket IDs.

Each `--decision-input` adds a source to the maintain report. Without inputs, maintain skips this advisory. Pass only files from the target project. For a paginated Multica list, include each page. Findings identify the record, field, quoted text and suggested fix. Line numbers refer to the story file or ticket description where the text can be located. A structured ticket field has no description line.

For a wording change, add an open row in `docs/uat-checklist.md` with the location, choice and PR. Continue through the normal security and test gates.
