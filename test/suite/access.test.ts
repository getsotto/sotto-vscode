import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { findOpenRequest } from '../../src/access-requests';

suite('Sotto Access request pages', () => {
  test('rejects absent and repeated cursors instead of reporting no existing request', async () => {
    await assert.rejects(findOpenRequest('dev', async () => '{"items":[]}'), /Invalid/);
    await assert.rejects(
      findOpenRequest('dev', async () => '{"items":[],"nextCursor":"repeat"}'),
      /Repeated/,
    );
  });
});

// The process probe is a script. Access uses a native executable on Windows.
(process.platform === 'win32' ? suite.skip : suite)('Sotto Access requests', () => {
  const requestId = '550e8400-e29b-41d4-a716-446655440000';
  const configuration = () => vscode.workspace.getConfiguration('sotto');

  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension('getsotto.sotto-vscode');
    assert.ok(extension);
    await extension.activate();
    const marker = process.env.SOTTO_PROBE_RESULT;
    assert.ok(marker);
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    const launcher = process.platform === 'win32' ? 'task-probe-cli.cmd' : 'task-probe-cli.mjs';
    await configuration().update('cliPath', path.join(extension.extensionPath, 'scripts', launcher),
      vscode.ConfigurationTarget.Global);
  });

  suiteTeardown(async () => {
    await configuration().update('cliPath', undefined, vscode.ConfigurationTarget.Global);
  });

  test('opens request confirmation in the selected workspace terminal', async () => {
    await rehearse('team-new', 'workspace-two', 'request', 'development-id');
  });

  test('opens the existing request from the second page instead of starting another', async () => {
    await rehearse('team-existing', 'workspace', 'show', requestId);
  });

  test('cancellation and unavailable lookup launch no action', async () => {
    for (const [mode, answers] of [
      ['cancel', [undefined]],
      ['unavailable', ['team-new', 'development-id']],
      ['old', ['team-new', 'development-id']],
      ['malformed', ['team-new', 'development-id']],
    ] as const) {
      const tasks: string[] = [];
      const listener = vscode.tasks.onDidStartTask(({ execution }) => tasks.push(execution.task.name));
      try {
        const { errors } = await invoke('workspace', answers, mode);
        assert.equal(tasks.length, 0);
        if (mode !== 'cancel') assert.equal(errors.length, 1);
      } finally {
        listener.dispose();
      }
    }
  });

  async function rehearse(org: string, folder: string, action: string, target: string): Promise<void> {
    const resultPath = process.env.SOTTO_PROBE_RESULT;
    assert.ok(resultPath);
    fs.rmSync(resultPath, { force: true });
    let listener: vscode.Disposable | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const ended = new Promise<number | undefined>((resolve) => {
        listener = vscode.tasks.onDidEndTaskProcess(({ execution, exitCode }) => {
          if (execution.task.source === 'Sotto') resolve(exitCode);
        });
        timer = setTimeout(() => resolve(undefined), 8_000);
      });
      const { errors, cwd } = await invoke(folder, [org, 'development-id']);
      assert.deepEqual(errors, []);
      assert.equal(await ended, 0);
      const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
      assert.deepEqual(result.args, ['access', '--org', org, action, target]);
      assert.equal(fs.realpathSync(result.cwd), fs.realpathSync(cwd));
      assert.equal(result.tty, true);
    } finally {
      listener?.dispose();
      clearTimeout(timer);
    }
  }

  async function invoke(folderName: string, answers: readonly (string | undefined)[], mode?: string) {
    const folder = vscode.workspace.workspaceFolders?.find(({ name }) => name === folderName);
    assert.ok(folder);
    const cwd = folder.uri.fsPath;
    const input = [...answers];
    const errors: string[] = [];
    const window = vscode.window as unknown as {
      showInputBox: () => Promise<string | undefined>;
      showInformationMessage: (message: string, ...choices: unknown[]) => Promise<unknown>;
      showErrorMessage: (message: string) => Promise<undefined>;
    };
    const original = {
      showInputBox: window.showInputBox,
      showInformationMessage: window.showInformationMessage,
      showErrorMessage: window.showErrorMessage,
    };
    const before = process.env.SOTTO_PROBE_ACCESS;
    if (mode !== undefined) process.env.SOTTO_PROBE_ACCESS = mode;
    window.showInputBox = async () => input.shift();
    window.showInformationMessage = async (_message, ...choices) =>
      choices.find((choice) => typeof choice === 'string');
    window.showErrorMessage = async (message) => { errors.push(message); return undefined; };
    try {
      await vscode.commands.executeCommand('sotto.requestAccess', vscode.Uri.joinPath(folder.uri, 'sotto.toml'));
      return { cwd, errors };
    } finally {
      Object.assign(window, original);
      if (before === undefined) delete process.env.SOTTO_PROBE_ACCESS;
      else process.env.SOTTO_PROBE_ACCESS = before;
    }
  }
});
