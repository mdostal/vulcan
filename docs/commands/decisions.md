# Work stops and UAT (PANT-4473)

A wording change should reach the working branch with a UAT entry. Only the work that depends on an owner decision waits.

Baseline must update known renders, preserve custom rules and existing checklist rows, and report stale managed rules in maintain. Test both a wording change and an architectural decision in story and ticket audits. Keep the audit read-only and independent of security and test gates. A checklist entry or a statement waiving approval must never count as an approval request. Publishing a message still needs a decision even if editing its text is easy.

Roll out through reviewed working-branch PRs. Votum and Human Review integration is deferred.
