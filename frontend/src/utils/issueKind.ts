import type { Issue, IssueKind } from '../types'

const DETERMINISTIC_RULE_PREFIXES = [
  'builtin-',
  'builtin_',
  'personal-',
  'personal_',
  'advisor-',
  'advisor_',
  'latex_',
  'bib_',
  'anon_',
]

export function getIssueKind(issue: Issue): IssueKind {
  if (issue.kind === 'thread' || issue.kind === 'check') {
    return issue.kind
  }
  if (issue.source === 'audit' || issue.source === 'bib' || issue.source === 'anon') {
    return 'check'
  }
  if (
    issue.source === 'de_ai' &&
    (issue.severity === 'minor' || issue.severity === 'style') &&
    DETERMINISTIC_RULE_PREFIXES.some((prefix) => (issue.rule_id || '').startsWith(prefix))
  ) {
    return 'check'
  }
  return 'thread'
}
