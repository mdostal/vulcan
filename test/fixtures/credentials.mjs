// Shared credential fixture table (vulcan-settings epic, S-13/S-14/S-15).
//
// One row per credential shape the settings secret scanner must refuse.
// vs-02 runs every row through the settings loader; vs-06/07/08/12 reuse the
// same table for the wizard, the server, init and the docs scan.
//
// Every value is built at runtime from pieces so the source file never holds
// a whole credential-shaped string (GitHub push protection, secret scanners).
// None of these are real credentials.
//
// Row fields:
//   name   short label for test titles
//   rule   the rule id lib/settings.mjs reports (SettingsError.errors[].rule)
//   where  where a test should put it in a settings document:
//            'why'  a free-text leaf (layers.tickets.why)
//            'choice' a layer choice (layers.main_language.choice)
//            'ref'  a models_keys reference name (layers.models_keys.refs[0])
//            'key'  a mapping KEY (value is the key name; leaf is harmless text)
//   value  the credential-shaped string (or the key name for where: 'key')
//   leak   the substring that must never appear in an error, stderr or log
const j = (...parts) => parts.join('');

export const CREDENTIAL_FIXTURES = Object.freeze([
  { name: 'GitHub classic token (ghp_)', rule: 'credential:github-token', where: 'ref', value: j('gh', 'p_', 'A1b2C3d4E5f6G7h8I9j0', 'K1l2M3n4O5p6Q7r8') },
  { name: 'GitHub OAuth token (gho_)', rule: 'credential:github-token', where: 'why', value: j('gh', 'o_', 'Z9y8X7w6V5u4T3s2R1q0', 'P9o8N7m6L5k4') },
  { name: 'GitHub server token (ghs_)', rule: 'credential:github-token', where: 'choice', value: j('gh', 's_', 'Mn0pQr1sTu2vWx3yZa4b', 'Cd5eFg6h') },
  { name: 'GitHub fine-grained PAT (github_pat_)', rule: 'credential:github-token', where: 'why', value: j('github', '_pat_', '11ABCDEFG0123456789', '_abcdefghijklmnopqrstuv') },
  { name: 'OpenAI-style key (sk-)', rule: 'credential:openai-key', where: 'why', value: j('s', 'k-', 'proj', 'Abcdef1234567890Ghijkl') },
  { name: 'Anthropic key (sk-ant-)', rule: 'credential:anthropic-key', where: 'why', value: j('s', 'k-ant-', 'api03-', 'Abcdefghij1234567890xyz') },
  { name: 'Slack bot token (xoxb-)', rule: 'credential:slack-token', where: 'why', value: j('xo', 'xb-', '1234567890-0987654321-', 'AbCdEfGhIjKl') },
  { name: 'AWS access key id (AKIA...)', rule: 'credential:aws-access-key', where: 'why', value: j('AK', 'IA', 'IOSFODNN7', 'EXAMPLE') },
  { name: 'Google API key (AIza)', rule: 'credential:google-api-key', where: 'why', value: j('AI', 'za', 'SyD', 'abcdefghijklmnopqrstuvwxyz0123') },
  { name: 'PRIVATE KEY block', rule: 'credential:private-key', where: 'why', value: j('-----BEGIN ', 'RSA PRIVATE', ' KEY-----\nMIIBOgIBAAJBAK', 'j34GkxFhD90vcNLYLInFEX6Ppy1tPf9Cnzj4p4WGeKLs1Pt8Qu\n-----END RSA ', 'PRIVATE KEY-----') },
  { name: 'JWT', rule: 'credential:jwt', where: 'why', value: j('ey', 'JhbGciOiJIUzI1NiJ9', '.', 'eyJzdWIiOiIxMjM0In0', '.', 'abcdefghijKLMNOP1234') },
  { name: 'URL with userinfo', rule: 'credential:url-userinfo', where: 'why', value: j('https://', 'deploy', ':', 'hunter2pass', '@example.com/repo.git') },
  { name: 'secret-like key name (api_key)', rule: 'secret-key-name', where: 'key', value: 'api_key', leak: 'placeholder-leaf-value-7781' },
  { name: 'secret-like key name (github_token)', rule: 'secret-key-name', where: 'key', value: 'github_token', leak: 'placeholder-leaf-value-7781' },
  { name: 'secret-like key name (password)', rule: 'secret-key-name', where: 'key', value: 'password', leak: 'placeholder-leaf-value-7781' },
  { name: 'high-entropy choice', rule: 'high-entropy', where: 'choice', value: j('Q7v9Xk2LpR4m', 'Z8tN1wB6yH3j', 'D5fG0sKc') },
  { name: 'high-entropy ref', rule: 'high-entropy', where: 'ref', value: j('h4Yt8Pq2Wm6Z', 'r9Lx3Nc7Vb1K', 'f5Gd0Sa') }
]);

/** The substring that must never be echoed for a row. */
export const leakOf = (row) => row.leak || row.value;
