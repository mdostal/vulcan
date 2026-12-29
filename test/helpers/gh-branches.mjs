// A fake `gh api` answer for the branch probes (PANT-3792): the list endpoint
// returns its first page (30, like gh without --paginate) and
// `branches/<name>` answers by name with the name or a 404.
export function branchesReply(args, names) {
  const target = String(args[1] || '');
  const i = target.indexOf('/branches/');
  if (i === -1) {
    return {
      code: 0,
      stdout: JSON.stringify(names.slice(0, 30).map((name) => ({ name }))),
      stderr: ''
    };
  }
  const name = decodeURIComponent(target.slice(i + '/branches/'.length));
  return names.includes(name)
    ? { code: 0, stdout: `${name}\n`, stderr: '' }
    : { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
}
