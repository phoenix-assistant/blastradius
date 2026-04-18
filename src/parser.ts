// Static call graph builder using regex-based parsing (no native deps)
// Supports JS/TS/Python function definitions and call sites

import * as fs from 'fs';
import * as path from 'path';
import { CallGraph, FunctionNode, EntryPointInfo, createEmptyGraph, addNode, addEdge } from './graph';

// Patterns for function definitions
const JS_FUNC_PATTERNS = [
  // function name(
  /(?:export\s+)?(?:async\s+)?function\s+(\w+)\s*\(/g,
  // const name = (...) =>
  /(?:export\s+)?(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s+)?\(?[^)]*\)?\s*=>/g,
  // class method: name(
  /^\s+(?:async\s+)?(\w+)\s*\([^)]*\)\s*\{/gm,
  // name: function(
  /(\w+)\s*:\s*(?:async\s+)?function\s*\(/g,
];

const PY_FUNC_PATTERNS = [
  /(?:async\s+)?def\s+(\w+)\s*\(/g,
];

// Entry point detection patterns
const ENTRY_POINT_PATTERNS: { pattern: RegExp; type: EntryPointInfo['type']; routeExtract?: RegExp }[] = [
  { pattern: /\.(get|post|put|delete|patch|all|use)\s*\(\s*['"`]([^'"`]+)['"`]/, type: 'api-endpoint' },
  { pattern: /router\.(get|post|put|delete|patch)\s*\(\s*['"`]([^'"`]+)['"`]/, type: 'api-endpoint' },
  { pattern: /\.(on|once|addEventListener)\s*\(\s*['"`]([^'"`]+)['"`]/, type: 'event-handler' },
  { pattern: /schedule|cron|setInterval/, type: 'cron-job' },
  { pattern: /\.command\s*\(\s*['"`]([^'"`]+)['"`]/, type: 'cli-command' },
  { pattern: /^export\s+(default\s+)?function/m, type: 'export' },
  { pattern: /module\.exports/, type: 'export' },
  { pattern: /@app\.(get|post|put|delete|route)\s*\(\s*['"]([^'"]+)['"]/, type: 'api-endpoint' },
];

function detectEntryPoint(line: string, fileContent: string): EntryPointInfo | undefined {
  for (const ep of ENTRY_POINT_PATTERNS) {
    const match = ep.pattern.exec(fileContent);
    if (match) {
      const route = match[2] || match[1];
      return { type: ep.type, route };
    }
  }
  return undefined;
}

function getLanguage(filePath: string): 'js' | 'python' | null {
  const ext = path.extname(filePath);
  if (['.js', '.ts', '.jsx', '.tsx', '.mjs', '.cjs'].includes(ext)) return 'js';
  if (ext === '.py') return 'python';
  return null;
}

interface FuncDef {
  name: string;
  line: number;
  endLine: number;
  body: string;
}

function extractFunctions(content: string, filePath: string): FuncDef[] {
  const lang = getLanguage(filePath);
  if (!lang) return [];

  const lines = content.split('\n');
  const patterns = lang === 'js' ? JS_FUNC_PATTERNS : PY_FUNC_PATTERNS;
  const funcs: FuncDef[] = [];
  const seen = new Set<string>();

  for (const pattern of patterns) {
    const re = new RegExp(pattern.source, pattern.flags);
    let match;
    while ((match = re.exec(content)) !== null) {
      const name = match[1];
      if (!name || name.startsWith('_') && name !== '__init__') continue;
      if (seen.has(name)) continue;
      seen.add(name);

      const lineNum = content.substring(0, match.index).split('\n').length;
      // Approximate function body: next 50 lines or until next function
      const bodyStart = lineNum - 1;
      const bodyEnd = Math.min(bodyStart + 50, lines.length);
      const body = lines.slice(bodyStart, bodyEnd).join('\n');

      funcs.push({ name, line: lineNum, endLine: bodyEnd, body });
    }
  }

  return funcs;
}

function extractCallsFromBody(body: string): string[] {
  const callPattern = /\b(\w+)\s*\(/g;
  const calls: string[] = [];
  const builtins = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'throw', 'new', 'typeof', 'instanceof', 'void', 'delete', 'await', 'yield', 'import', 'require', 'console', 'Math', 'JSON', 'Object', 'Array', 'String', 'Number', 'Boolean', 'Date', 'Promise', 'Map', 'Set', 'Error', 'RegExp', 'parseInt', 'parseFloat', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'print', 'len', 'range', 'str', 'int', 'float', 'list', 'dict', 'set', 'tuple', 'super', 'self']);

  let match;
  while ((match = callPattern.exec(body)) !== null) {
    const name = match[1];
    if (!builtins.has(name) && name[0] !== name[0].toUpperCase()) {
      calls.push(name);
    }
  }
  return [...new Set(calls)];
}

export function buildCallGraphFromDir(dir: string): CallGraph {
  const graph = createEmptyGraph();
  const files = walkDir(dir);
  const allFuncs: Map<string, { node: FunctionNode; body: string }> = new Map();

  // First pass: collect all function definitions
  for (const file of files) {
    const relPath = path.relative(dir, file);
    const content = fs.readFileSync(file, 'utf-8');
    const funcs = extractFunctions(content, file);

    for (const func of funcs) {
      const node: FunctionNode = {
        name: func.name,
        file: relPath,
        line: func.line,
        id: `${relPath}:${func.name}`,
        entryPoint: detectEntryPoint(func.body, content),
      };
      addNode(graph, node);
      allFuncs.set(func.name, { node, body: func.body });
    }
  }

  // Second pass: resolve calls
  for (const [name, { node, body }] of allFuncs) {
    const calls = extractCallsFromBody(body);
    for (const calleeName of calls) {
      if (calleeName === name) continue; // skip recursion
      const calleeInfo = allFuncs.get(calleeName);
      if (calleeInfo) {
        addEdge(graph, {
          caller: node,
          callee: calleeInfo.node,
          frequency: 1,
        });
      }
    }
  }

  return graph;
}

function walkDir(dir: string): string[] {
  const results: string[] = [];
  const skipDirs = new Set(['node_modules', '.git', 'dist', 'build', '__pycache__', '.venv', 'venv']);

  function walk(d: string) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (skipDirs.has(entry.name)) continue;
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (getLanguage(entry.name)) {
        results.push(full);
      }
    }
  }

  walk(dir);
  return results;
}

export function getChangedFunctions(graph: CallGraph, changedFiles: string[]): FunctionNode[] {
  const changed: FunctionNode[] = [];
  for (const [id, node] of graph.nodes) {
    if (changedFiles.some(f => node.file === f || node.file.endsWith(f) || f.endsWith(node.file))) {
      changed.push(node);
    }
  }
  return changed;
}

export function parseDiffForFiles(diff: string): string[] {
  const files: string[] = [];
  const pattern = /^(?:diff --git a\/(.+?) b\/|^\+\+\+ b\/(.+?)$)/gm;
  let match;
  while ((match = pattern.exec(diff)) !== null) {
    const file = match[1] || match[2];
    if (file && !files.includes(file)) {
      files.push(file);
    }
  }
  return files;
}
