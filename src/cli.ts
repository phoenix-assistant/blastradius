#!/usr/bin/env node
// CLI for blastradius

import * as fs from 'fs';
import * as path from 'path';
import { analyze } from './index';

function usage() {
  console.log(`
blastradius — Change Impact Predictor

Usage:
  blastradius analyze <dir> --changed <file1> [file2 ...]
  blastradius analyze <dir> --diff <git-diff-file>
  blastradius analyze <dir> --diff - (read diff from stdin)

Options:
  --trace <path>     OpenTelemetry trace JSON for runtime call frequencies
  --json             Output raw JSON (default: formatted)
  --help             Show this help

Examples:
  blastradius analyze ./src --changed src/payments.ts src/auth.ts
  git diff HEAD~1 | blastradius analyze ./src --diff -
  blastradius analyze ./src --changed src/api.ts --trace traces.json
`);
}

async function main() {
  const args = process.argv.slice(2);

  if (args.includes('--help') || args.length === 0) {
    usage();
    process.exit(0);
  }

  if (args[0] !== 'analyze') {
    console.error(`Unknown command: ${args[0]}`);
    usage();
    process.exit(1);
  }

  const dir = args[1];
  if (!dir || !fs.existsSync(dir)) {
    console.error(`Directory not found: ${dir}`);
    process.exit(1);
  }

  const changedFiles: string[] = [];
  let diffContent: string | undefined;
  let tracePath: string | undefined;
  let jsonOutput = false;

  let i = 2;
  while (i < args.length) {
    switch (args[i]) {
      case '--changed':
        i++;
        while (i < args.length && !args[i].startsWith('--')) {
          changedFiles.push(args[i]);
          i++;
        }
        break;
      case '--diff':
        i++;
        const diffArg = args[i];
        if (diffArg === '-') {
          diffContent = fs.readFileSync(0, 'utf-8');
        } else if (diffArg && fs.existsSync(diffArg)) {
          diffContent = fs.readFileSync(diffArg, 'utf-8');
        } else {
          console.error(`Diff file not found: ${diffArg}`);
          process.exit(1);
        }
        i++;
        break;
      case '--trace':
        i++;
        tracePath = args[i];
        i++;
        break;
      case '--json':
        jsonOutput = true;
        i++;
        break;
      default:
        console.error(`Unknown option: ${args[i]}`);
        usage();
        process.exit(1);
    }
  }

  const result = analyze(path.resolve(dir), {
    changedFiles,
    diff: diffContent,
    tracePath,
  });

  if (jsonOutput) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    printFormatted(result);
  }
}

function printFormatted(result: ReturnType<typeof analyze>) {
  const colors = {
    red: '\x1b[31m',
    yellow: '\x1b[33m',
    green: '\x1b[32m',
    cyan: '\x1b[36m',
    bold: '\x1b[1m',
    reset: '\x1b[0m',
  };

  const levelColor = {
    critical: colors.red,
    high: colors.red,
    medium: colors.yellow,
    low: colors.green,
  };

  console.log(`\n${colors.bold}🔥 Blast Radius Analysis${colors.reset}\n`);
  console.log(`Changed functions: ${result.changed_functions}`);
  console.log(`Risk score: ${levelColor[result.risk_level]}${result.risk_score}/100${colors.reset}`);
  console.log(`Risk level: ${levelColor[result.risk_level]}${result.risk_level.toUpperCase()}${colors.reset}\n`);

  if (result.impacts.length > 0) {
    console.log(`${colors.bold}Impacts:${colors.reset}`);
    for (const impact of result.impacts) {
      console.log(`\n  ${colors.cyan}${impact.function}${colors.reset} (${impact.file})`);
      console.log(`    Risk: ${impact.risk}/100`);
      console.log(`    Direct callers: ${impact.direct_callers}`);
      console.log(`    Transitive callers: ${impact.transitive_callers}`);
      if (impact.affected_endpoints.length > 0) {
        console.log(`    Affected endpoints: ${impact.affected_endpoints.join(', ')}`);
      }
      console.log(`    Est. daily calls: ${impact.estimated_daily_calls.toLocaleString()}`);
      console.log(`    → ${impact.recommendation}`);
    }
  }

  if (result.safe_changes.length > 0) {
    console.log(`\n${colors.green}Safe changes:${colors.reset}`);
    for (const safe of result.safe_changes) {
      console.log(`  ✓ ${safe}`);
    }
  }

  console.log('');
}

main().catch(err => {
  console.error('Error:', err.message);
  process.exit(1);
});
