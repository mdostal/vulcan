# Traceability: vulcan#89 to stories

**Author:** tpm, `/plugin-hive:plan --from-triage t-001`. AC numbers are 1-based positions in
each story's `acceptance_criteria` list (`stories/<id>.yaml`).

```
TRACEABILITY: Mapped: 13 of 13 (4 done-when, 9 requirements)
GAPS: none unmapped; 4 flags (see section 4)
```

## 1. Done-when items

| # | Done-when (vulcan#89) | Stories and criteria | Evidence | Flag |
|---|---|---|---|---|
| D1 | One setting change changes the next provision/baseline output with no code change | vs-03 AC2 (branch_strategy flip, kickoff hive config); vs-04 AC2 (tickets to not_chosen, baseline rule file) | Recording-fake pushes compared before and after the owner-file edit | none |
| D2 | With "ours", a fleet dry run proposes nothing today's version would not | vs-01 AC1-AC6 (goldens); vs-03 AC1; vs-04 AC1; vs-05 AC8 (only documented repo_owned); vs-09 AC6; vs-11 AC1-AC2 (real repo list) | Goldens byte-equal plus manual fleet / provision --dry diff | F3, F4 |
| D3 | With plain, a new repo has no Pantheon/Multica/Mnemosyne trace | vs-09 AC1-AC5; vs-04 AC4 (plain names); vs-02 AC5 (no Portunus in plain) | `test/plain-set-trace.test.mjs` over pushes, PR text, argv; second pass records nothing | none |
| D4 | Settings readable and changeable in the UI and the CLI | CLI: vs-02 AC12 (show/get), vs-06 AC1 (set), vs-07 AC1-AC3 (init). UI: vs-13 AC1, AC3 (read, edit), vs-14, vs-15 | CLI tests with scripted stdin; app.inject; vitest+jsdom | F1 |

## 2. Requirements

| Requirement (vulcan#89) | Stories and criteria | Flag |
|---|---|---|
| Two shipped sets (ours, plain) | vs-02 AC1; vs-03 AC1 (ours = today); vs-09 AC1 (plain clean) | none |
| Strictness (required/preferred/allowed/off, not_chosen separate) | vs-02 AC2, AC8; vs-03 AC7 (§6.1 effects); vs-08 AC2-AC3, AC10; vs-06 AC4 | none |
| Why line per choice | vs-02 AC1 (every chosen layer has why), AC12 (show prints why); vs-13 AC6 (shown as text) | none |
| Repo override with reason | vs-08 AC1-AC4, AC8, AC10, AC12 | none |
| Maintain never overwrites | vs-05 AC3-AC5; vs-08 AC11 | none |
| Rule file generated from settings | vs-04 AC1-AC5 | none |
| First-run walk with not_chosen | vs-07 AC1-AC5; vs-14 AC2-AC5 | none |
| All five commands read settings | vs-03 AC3, AC4 (provision, import, kickoff, baseline, maintain plus fleet; one load) | none |
| To-ask layers stay open | vs-02 AC1, AC12 (listed as open); vs-07 AC4; vs-14 AC4 | F2 |

## 3. Security requirements scored 80 or more

| Id | Stories (criteria) |
|---|---|
| S-1 | vs-02 AC8 (merge); vs-08 AC2 |
| S-2 | vs-06 AC7 (CLI accept); vs-08 AC3 |
| S-3 | vs-08 AC1, AC4, AC5 |
| S-4 | vs-08 AC6 |
| S-5 | vs-02 AC2 |
| S-9 | vs-12 AC3; vs-13 AC8 |
| S-10 | vs-02 AC5; vs-09 AC5 |
| S-11 | vs-02 AC3, AC6; vs-06 AC2; vs-07 AC6; vs-08 AC7; vs-12 AC7; vs-14 AC6 |
| S-13 | vs-02 AC6; vs-06 AC2; vs-07 AC6; vs-08 AC7; vs-12 AC7 |
| S-14 | vs-02 AC6; vs-06 AC2; vs-07 AC6; vs-08 AC7; vs-12 AC7 |
| S-15 | vs-02 AC6; vs-08 AC7 |
| S-20 | vs-12 AC1 |
| S-21 | vs-12 AC2; vs-14 AC6 |
| S-23 | vs-12 AC4 |
| S-24 | vs-12 AC6 |
| S-30 | vs-10 AC1, AC2 |
| S-31 | vs-10 AC3 |
| S-32 | vs-10 AC4 |
| S-35 | vs-02 AC7 |
| S-40 | vs-02 AC10; vs-03 AC3 |
| S-41 | vs-02 AC11; vs-06 AC3; vs-12 AC9; vs-14 AC6 |

All 21 are mapped. Hardening items below 80 are carried too: S-6 (vs-04, vs-08, vs-15), S-7
(vs-08), S-8 (vs-03), S-12 (vs-10), S-16 and S-34 (vs-02), S-22, S-25, S-26 (vs-06, vs-12),
S-27 (vs-13, vs-15), S-33 (vs-06, vs-07, vs-10), S-42 (vs-06), S-50 (vs-02, vs-08), S-51 (vs-02).
S-43 depends on B8 and is covered by vs-12 AC10 if the token is accepted.

## 4. Flags (mapped, but conditional)

- **F1 (D4 UI half).** vs-12 to vs-15 are gated on ADR 0002 acceptance (B13) and wireframe
  approval. If the ADR is not accepted, B14 moves them to a follow-up epic, and D4 is met in this
  epic by its CLI half only, with that owner decision recorded.
- **F2 (to-ask layers).** A1-A5 stay `not_chosen`. Asking for a licence per product during
  provision (A5) is not built until A5 is answered. The `updates` and `main_language` layers
  are stored and shown, but no command acts on them yet.
- **F3 (D2 real fleet).** The real `pantheon.gods.yaml` (pantheon-v2) is unverified (design §8).
  vs-11 AC4 marks the evidence absent, not passed, if the build lane cannot reach the real list.
- **F4 (D2 behaviour change).** vs-05 deliberately produces fewer PRs (`repo_owned`). Design §6.1
  counts any new finding as "proposing"; `repo_owned` removes proposals rather than adding them,
  so D2 holds, but each case must be listed in the vs-11 evidence.
