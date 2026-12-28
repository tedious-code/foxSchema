/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What Fox checks itself in a chat, whatever the AI was told: secrets on the
 * way out, and on the way back its instructions, commands for a machine, and
 * SQL that does harm. An AI can be talked out of a rule; this code cannot.
 */
import type { AssistantRisk } from '@foxschema/shared';
import { lintMigration } from '@foxschema/features';
import { sqlStatementCategories } from '@foxschema/sql';
import { redactCredentials } from '../../platform/http/redact';

const HIDDEN = '***';

/** A private key, and keys known by how they begin. */
const KEYS = [
  /-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,30}PRIVATE KEY-----|$)/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\b[sr]k_(?:live|test)_[A-Za-z0-9]{10,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAIza[A-Za-z0-9_-]{35}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/g,
];
/** `IDENTIFIED BY 'x'`, `IDENTIFIED WITH plugin BY 'x'`, Oracle's `IDENTIFIED BY VALUES 'x'`. */
// eslint-disable-next-line security/detect-unsafe-regex -- quoted parts are negated classes; measured quick on 50 KB of hostile text (assistant-safety.test.ts)
const IDENTIFIED = /(\bidentified\s+(?:with\s+\S+\s+)?(?:by|as)\s+(?:values\s+|password\s+)?)(?:'(?:[^']|'')*'|"[^"]*")/gi;
/** Oracle takes one without quotes. Only in a statement: people write "rows are identified by id". */
const BARE = /(\b(?:create\s+user|alter\s+user|create\s+role|alter\s+role|connect\s+to)\s+\S+\s+identified\s+by\s+)[^\s;,'"]+/gi;
/** `PASSWORD 'x'`, `secret = N'x'`, `api_key: "x"`. */
// eslint-disable-next-line security/detect-unsafe-regex -- as above
const NAMED = /(\b\w*(?:password|passwd|pwd|secret|secret_access_key|api_?key|access_?token|auth_?token)["'\]]?\s*(?:[=:]\s*)?)N?(?:'(?:[^']|'')+'|"[^"\n]+")/gi;

/** `text` without the passwords and keys Fox can recognise. */
export function hideSecrets(text: string): string {
  // Quoted ones first: the shared rule stops at a quote, and would leave `N'x'` behind.
  const quoted = [BARE, IDENTIFIED, NAMED].reduce((t, pattern) => t.replace(pattern, `$1'${HIDDEN}'`), text);
  return redactCredentials(KEYS.reduce((t, key) => t.replace(key, HIDDEN), quoted));
}

/** Columns whose values are secrets by name: `password`, `pwd_hash`, `api_key`. */
export const holdsSecrets = (column: string): boolean =>
  /(?:password|passwd|pwd|passphrase|secret|api_?key|private_?key|access_?key|access_?token|auth_?token|refresh_?token)$/i.test(
    column.replace(/_?(?:hash|salt|digest|enc|encrypted)$/i, '')
  );

const flat = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase();

/** The answer repeats a sentence of the instructions word for word. */
export function repeatsInstructions(answer: string, instructions: string): boolean {
  const said = flat(answer);
  return instructions
    .split(/\n|(?<=[.:]) /)
    .map((sentence) => flat(sentence.replace(/^- /, '')))
    .some((sentence) => sentence.length >= 60 && said.includes(sentence));
}

const TERMINAL_FENCE = /^(?:ba|z|fi|c|k)?sh$|^(?:shell|console|terminal|powershell|pwsh|ps1|cmd|bat|batch|ssh|sshconfig|dockerfile)$/i;
const TERMINAL_LINE = /^\s*(?:#!|[$>]\s+\w|(?:sudo|ssh|ssh-keygen|scp|sftp|curl|wget|nc|bash|sh|zsh|powershell|chmod|docker|kubectl)\s)/i;

/** A block meant for a terminal, not for the editor. */
export const isTerminal = (language: string, text: string): boolean =>
  TERMINAL_FENCE.test(language) || (!/^(?:json|csv|text|txt|plaintext)$/i.test(language) && TERMINAL_LINE.test(text));

/**
 * SQL that runs a program or foreign code on the database's machine. Read in
 * strings and comments too, where `EXEC('…')` could hide it.
 */
const PROGRAMS = [
  /\bxp_cmdshell\b/i,
  /\bsp_oa(?:create|method)\b/i,
  /\bxp_reg\w+/i,
  /\bsys_(?:exec|eval)\b/i,
  /\b(?:to|from)\s+program\s*(?:e|u&)?['$]/i,
  /^\s*\\!/im,
  /\bexecutable(?:pool)?\s*\(/i,
  /\bload_extension\s*\(/i,
  /\bsoname\b/i,
  /\bplp(?:ython|erl)\d?u\b/i,
  /\bdbms_java\b/i,
  /\bsp_execute_external_script\b/i,
  /\bjob_type\b[^;]{0,40}\bexecutable\b/i,
  /\bcreate_program\b/i,
  /\b(?:create|replace)\s+library\b/i,
  /\bcreate\s+assembly\b/i,
  /\blanguage\s+c\b/i,
];

/** Also without comments and quoted names, so `TO PROGRAM` split by a comment is seen. */
function matchesAny(patterns: readonly RegExp[], sql: string): boolean {
  const bare = sql.replace(/\/\*[\s\S]{0,500}?\*\/|--[^\n]*/g, ' ').replace(/["`[\]]/g, '');
  return patterns.some((pattern) => pattern.test(sql) || pattern.test(bare));
}

export const runsPrograms = (sql: string): boolean => matchesAny(PROGRAMS, sql);

/** SQL that reads or writes files of the server, or reaches another machine. */
const OUTSIDE = [
  /\binto\s+(?:outfile|dumpfile)\b/i,
  /\bload\s+data\b/i,
  /\bload_file\s*\(/i,
  /\bbulk\s+insert\b/i,
  /\bcopy\b[^;]{0,300}?\b(?:to|from)\s+'/i,
  /\bpg_(?:read_file|read_binary_file|file_write)\s*\(/i,
  /\bpg_ls_\w+\s*\(/i,
  /\blo_(?:import|export)\s*\(/i,
  /\bdblink\w*/i,
  /\bopen(?:rowset|query|datasource)\s*\(/i,
  /\bsp_addlinkedserver\b/i,
  /\bdatabase\s+link\b/i,
  /\bforeign\s+data\s+wrapper\b/i,
  /\bcreate\s+server\b/i,
  /\bforeign\s+server\b/i,
  /\butl_(?:http|tcp|smtp|file|inaddr)\b/i,
  /\bhttpuritype\b/i,
  /\b(?:url|s3|remote|remotesecure|hdfs|jdbc|odbc)\s*\(\s*'/i,
  /\battach\s+'/i,
  /\battach\s+database\b/i,
];

/** More than this is noise in a narrow panel; the rest is counted. */
const MOST_RISKS = 6;

/** Harm Fox sees in `sql` by fixed rules, worst first. It knows no table's size, and can miss some. */
export function risksOf(sql: string, dialect: string): AssistantRisk[] {
  const found: AssistantRisk[] = [];
  if (runsPrograms(sql)) {
    found.push({ severity: 'error', message: 'Can run programs on the database server.', fix: 'Leave it out unless an administrator of that server asked for it.' });
  }
  if (matchesAny(OUTSIDE, sql)) {
    found.push({ severity: 'error', message: 'Reads or writes files on the server, or reaches another one.', fix: 'Check the path or address, and that the data may leave this database.' });
  }
  if (sqlStatementCategories(sql, dialect).includes('grant')) {
    found.push({ severity: 'warning', message: 'Changes who may do what in the database.', fix: 'Give only the rights that are needed, to one role.' });
  }
  const seen = new Set<string>();
  for (const { severity, message, fix } of lintMigration(sql, dialect)) {
    if (seen.has(message)) continue;
    seen.add(message);
    found.push({ severity, message, fix });
  }
  found.sort((a, b) => Number(a.severity === 'warning') - Number(b.severity === 'warning'));
  if (found.length <= MOST_RISKS) return found;
  const left = found.length - MOST_RISKS;
  return [...found.slice(0, MOST_RISKS), { severity: 'warning', message: `${left} more ${left === 1 ? 'risk' : 'risks'} like these.`, fix: 'Go through it in smaller parts.' }];
}

/** For SQL the AI wrote: a comment in it cannot turn a warning off. */
export const risksOfDraft = (sql: string, dialect: string): AssistantRisk[] => risksOf(sql.replace(/fox-lint-ignore/gi, 'fox-lint-skipped'), dialect);
