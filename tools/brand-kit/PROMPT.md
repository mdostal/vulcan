# The prompt: brand, logo, motion, tokens and screens for one repo

Paste the block below to an agent that has the `plugin-hive` skills, and fill in the first line. One agent per repo.

```text
REPO: OWNER/NAME. WHAT I WANT DIFFERENT: nothing yet.

Give this repo its full look by running the hive's skills. You run them; you do not replace them.

RULES
1. Where a step names a skill, call it with the Skill tool and let its own agents work. Your own brand guide, logo or review does not count.
2. If a skill or its tool fails, tell me which and the exact error, and use the other way named in the step. If there is none, stop. Never skip silently.
3. Do these steps, in this order, in this repo only. No features, no refactoring. Anything else you notice: one line in the report.
4. At each STOP, show me what is asked and end your turn. Do not answer for me. Do not stop anywhere else.
5. Never redraw or improve a logo I picked. Trace it exactly.
6. Delete no candidate: all go to the remote branch archive/logo-explorations.
7. Keys only through Portunus exec, never in chat, files or commits. No personal data in the repo.
8. Read the repo's CLAUDE.md. Work in a separate worktree for the branch `brand`, scratch in SCRATCH/REPO/brand (SCRATCH is a folder outside the repo).
9. Keep .pHive/brand/RUN.md: per step the skill, how it ran, its files, and done, failed or not run. No files means not done.

STEPS
0. LOOK. No .pHive/project-profile.yaml: run /plugin-hive:kickoff. List brand, logo, motion, tokens, drawings, judgement, tests: there, old, missing or not needed.
STOP 1: that list, with keep, change, rebuild or make for each, and all your brand questions at once, each with your suggestion.

1. BRAND. /plugin-hive:brand-system. Light and dark, contrast measured, meaning never only in red and green. Look at our other products first; it must not look like them.

2. LOGO. /plugin-hive:logo-exploration, two rounds of three ideas. Each idea says two things in one shape (Sosia: two faces that are also an open book). A plain picture of a tool, a letter in a box or a stock icon is not an idea. Brief the models with the product's story, not a slogan. If the image tool is down, use the kit (the hive's own code, other models):
   mkdir -p SCRATCH/REPO/brand && git -C VULCAN fetch origin && git -C VULCAN archive origin/main tools/brand-kit | tar x -C SCRATCH/REPO/brand   (VULCAN is your clone of vulcan)
   Read its README. All three models, eight pictures per idea.
   Before judging, put the best beside the logos of Sosia and Vesta. If they are weaker, or all look alike, write new ideas and go again.

3. JUDGES. Kit: the 12 to 20 best. Thirty people score alone, argue about the top five, vote. All thirty must answer.
   STOP 2: all candidates, the top five large (light, dark, one colour, 16 px), scores, votes, best arguments for and against, and your own choice. I pick, or ask for another round.

4. LOGO FILES from my pick: SVG light, dark, one colour; app icon, favicon, share picture, USAGE.md. Prove the trace matches my pick.

5. MOTION. Skill motion-director. Few movements, each with a reason, in one file, plus a version for less motion. An opening animation only if I ask; it ends on the exact logo.

6. TOKENS. /plugin-hive:design-system. The css is made from tokens.json; scripts/verify fails on a difference or low contrast.

7. SCREENS. /plugin-hive:design: every screen in light, dark and 390 px, with empty, loading and error states.

8. JUDGE THE SCREENS. /plugin-hive:design-review, then the skill ariadne-ui-overhaul (contrast, motion, thirty people). Fix, measure again, give before and after.
   STOP 3: the screens and RUN.md. After my yes, one pull request.

Start with step 0.
```
