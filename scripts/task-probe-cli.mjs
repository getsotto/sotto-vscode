#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--version') {
  process.stdout.write(`${process.env.SOTTO_PROBE_CLI_VERSION ?? 'sotto 0.9.0'}\n`);
  process.exit(0);
}

if (args[0] === 'access') {
  if (process.env.SOTTO_PROBE_ACCESS === 'old') process.exit(2);
  if (args.includes('--help')) {
    const action = args.includes('show') ? 'show [OPTIONS] <ID>' : 'request [OPTIONS] <ENVIRONMENT_ID>';
    process.stdout.write(`Usage: sotto.exe access --org <ORG> ${action}\n`);
    process.exit(0);
  }
  if (args.includes('my-requests')) {
    if (process.env.SOTTO_PROBE_ACCESS === 'unavailable') process.exit(5);
    if (process.env.SOTTO_PROBE_ACCESS === 'malformed') {
      process.stdout.write('{"items":[]}');
      process.exit(0);
    }
    const existing = args[args.indexOf('--org') + 1] === 'team-existing';
    const cursor = args.some((argument) => argument === '--cursor' || argument.startsWith('--cursor='));
    process.stdout.write(JSON.stringify({
      items: cursor ? [{
        id: '550e8400-e29b-41d4-a716-446655440000',
        environment: 'development-id',
        label: 'Development',
        state: 'Pending',
        submittedAt: '2026-12-15T10:00:00Z',
      }] : [{
        id: '550e8400-e29b-41d4-a716-446655440001',
        environment: 'other-development-id',
        label: 'Development',
        state: 'Pending',
        submittedAt: '2026-12-15T10:00:00Z',
      }],
      nextCursor: existing && !cursor ? 'second-page' : null,
    }));
    process.exit(0);
  }
  if (args.includes('request') || args.includes('show')) {
    writeFileSync(process.env.SOTTO_PROBE_RESULT, JSON.stringify({
      args,
      cwd: process.cwd(),
      tty: !!process.stdin.isTTY,
    }));
    process.exit(0);
  }
  process.exit(2);
}

let environment;
if (args[0] === '--env') {
  environment = args[1];
  args.splice(0, 2);
}

if (args.shift() !== 'run' || args.shift() !== '--') {
  process.stderr.write('probe CLI received an unexpected Sotto argument shape\n');
  process.exit(64);
}

const [command, ...commandArgs] = args;
if (!command) {
  process.stderr.write('probe CLI received no child command\n');
  process.exit(64);
}

if (commandArgs[1] === 'prompt') {
  if (process.env.SOTTO_PROBE_PROMPT_MARKER) {
    writeFileSync(process.env.SOTTO_PROBE_PROMPT_MARKER, 'prompt-ready');
  }
  await readHiddenLine();
  process.stdout.write('probe hidden input received\n');
}

process.stdout.write(`probe environment: ${environment ?? '(project default)'}\n`);
const child = spawn(command, commandArgs, {
  stdio: 'inherit',
  env: {
    ...process.env,
    SOTTO_PROBE_SENTINEL: 'local-test-only',
    SOTTO_PROBE_ENVIRONMENT: environment ?? '',
  },
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}

child.on('error', (error) => {
  process.stderr.write(`probe child failed to start: ${error.message}\n`);
  process.exitCode = 127;
});
child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
  }
  process.exitCode = code ?? 1;
});

function readHiddenLine() {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
      process.stderr.write('probe unlock prompt requires a task terminal\n');
      reject(new Error('stdin is not a TTY'));
      return;
    }

    process.stderr.write('Probe unlock prompt (hidden): ');
    process.stdin.setRawMode(true);
    process.stdin.resume();
    let receivedInput = false;
    const restore = () => {
      process.stdin.off('data', onData);
      process.stdin.setRawMode(false);
      process.stdin.pause();
    };
    const onData = (chunk) => {
      for (const byte of chunk) {
        if (byte === 3) {
          restore();
          process.stderr.write('\n');
          reject(new Error('probe prompt cancelled'));
          return;
        }
        if (byte === 10 || byte === 13) {
          restore();
          process.stderr.write('\n');
          resolve(receivedInput);
          return;
        }
        receivedInput = true;
      }
    };
    process.stdin.on('data', onData);
  }).catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  });
}
