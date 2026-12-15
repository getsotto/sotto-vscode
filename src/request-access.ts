import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { findOpenRequest, isAccessId } from './access-requests';

const projectFile = 'sotto.toml';
const idProblem = 'Enter an exact ID containing letters, digits, hyphens or underscores.';
const lookupProblem =
  'Could not verify your open Sotto Access requests. Try again or check My requests in Sotto Access.';
// The CLI can wait up to five minutes for browser consent.
const lookupTimeout = 360_000;

interface AccessAction {
  command: 'show' | 'request';
  target: string;
}

export async function requestAccess(resource?: vscode.Uri): Promise<void> {
  if (!vscode.workspace.isTrusted) {
    void vscode.window.showErrorMessage('Trust this workspace before requesting Sotto Access.');
    return;
  }

  const folder = await selectRequestFolder(resource);
  if (!folder) return;
  const cwd = folder.uri.fsPath;
  if (folder.uri.scheme !== 'file' || !(await hasProjectFile(cwd))) {
    void vscode.window.showErrorMessage(
      'Select a local workspace folder with its own sotto.toml before requesting Sotto Access.',
    );
    return;
  }

  const configuredCliPath = vscode.workspace.getConfiguration('sotto').get<string>('cliPath', '');
  const configured = configuredCliPath.trim();
  const executable = process.platform === 'win32' && !configured
    ? await findWindowsExecutable()
    : configured || 'sotto';
  if (!executable || (process.platform === 'win32' &&
    (!path.isAbsolute(executable) || !/\.exe$/i.test(executable)))) {
    void vscode.window.showErrorMessage(
      'Set the machine setting `sotto.cliPath` to an absolute path to the native Sotto executable (sotto.exe).',
    );
    return;
  }

  const organisation = await promptForId('Enter the exact Sotto organisation ID');
  if (organisation === undefined) return;
  const environment = await promptForId('Enter the exact environment ID');
  if (environment === undefined) return;

  const confirmation = await vscode.window.showInformationMessage(
    'Check the Sotto Access identifiers',
    {
      modal: true,
      detail: `Organisation ID: ${organisation}\nEnvironment ID: ${environment}\nWorkspace folder: ${cwd}`,
    },
    'Continue',
  );
  if (confirmation !== 'Continue') return;

  const organisationArgs = organisation.startsWith('-') ? [`--org=${organisation}`] : ['--org', organisation];
  const baseArgs = ['access', ...organisationArgs];

  const action = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'Checking open Sotto Access requests',
      cancellable: true,
    },
    async (progress, token): Promise<AccessAction | undefined> => {
      const controller = new AbortController();
      const cancellation = token.onCancellationRequested(() => controller.abort());
      if (token.isCancellationRequested) controller.abort();

      try {
        progress.report({ message: 'Complete Sotto authorisation in your browser when prompted.' });
        const deadline = Date.now() + lookupTimeout;
        let existing: string | undefined;
        try {
          existing = await findOpenRequest(environment, (cursor) => {
            const listArgs = [...baseArgs, 'my-requests', '--json'];
            if (cursor !== undefined) listArgs.push(`--cursor=${cursor}`);
            return readCli(executable, listArgs, cwd, controller.signal, deadline - Date.now());
          });
        } catch {
          if (!token.isCancellationRequested) void vscode.window.showErrorMessage(lookupProblem);
          return undefined;
        }
        if (token.isCancellationRequested) return undefined;

        const command = existing ? 'show' : 'request';
        const supported = await supportsAction(executable, command, cwd, controller.signal);
        if (token.isCancellationRequested) return undefined;
        if (!supported) {
          void vscode.window.showErrorMessage(
            'Install a Sotto CLI that supports Access requests, or open Sotto Access in your browser.',
          );
          return undefined;
        }
        return { command, target: existing ?? environment };
      } finally {
        cancellation.dispose();
      }
    },
  );
  if (!action || !vscode.workspace.isTrusted || !vscode.workspace.getWorkspaceFolder(folder.uri)) return;

  // Exact IDs may start with a hyphen, which the CLI would otherwise parse as an option.
  const targetArgs = action.target.startsWith('-') ? ['--', action.target] : [action.target];
  const task = new vscode.Task(
    { type: 'sotto-access' },
    folder,
    action.command === 'show' ? 'Show Existing Environment Access Request' : 'Request Environment Access',
    'Sotto',
    new vscode.ProcessExecution(executable, [...baseArgs, action.command, ...targetArgs], { cwd }),
  );
  task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, focus: true };
  try {
    await vscode.tasks.executeTask(task);
  } catch {
    void vscode.window.showErrorMessage('Could not start the Sotto Access task.');
  }
}

async function selectRequestFolder(
  resource: vscode.Uri | undefined,
): Promise<vscode.WorkspaceFolder | undefined> {
  if (resource !== undefined) {
    const folder = resource instanceof vscode.Uri && resource.scheme === 'file'
      ? vscode.workspace.getWorkspaceFolder(resource)
      : undefined;
    if (
      folder &&
      path.basename(resource.fsPath) === projectFile &&
      path.relative(folder.uri.fsPath, path.dirname(resource.fsPath)) === ''
    ) {
      return folder;
    }
    void vscode.window.showErrorMessage('Select the sotto.toml at the root of a local workspace folder.');
    return undefined;
  }

  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length === 0) {
    void vscode.window.showErrorMessage('Open a workspace folder before requesting Sotto Access.');
    return undefined;
  }
  return folders.length === 1 ? folders[0] : vscode.window.showWorkspaceFolderPick({
    placeHolder: 'Choose the workspace folder for the Sotto Access request',
  });
}

async function hasProjectFile(cwd: string): Promise<boolean> {
  try {
    return (await stat(path.join(cwd, projectFile))).isFile();
  } catch {
    return false;
  }
}

async function promptForId(prompt: string): Promise<string | undefined> {
  const value = await vscode.window.showInputBox({
    prompt,
    validateInput: (input) => isAccessId(input) ? undefined : idProblem,
  });
  if (value === undefined || isAccessId(value)) return value;

  void vscode.window.showErrorMessage(idProblem);
  return undefined;
}

async function findWindowsExecutable(): Promise<string | undefined> {
  for (const directory of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(directory)) continue;
    const candidate = path.join(directory, 'sotto.exe');
    try {
      if ((await stat(candidate)).isFile()) return candidate;
    } catch {
      // Continue through the configured PATH when a directory is unavailable.
    }
  }
  return undefined;
}

async function supportsAction(
  executable: string,
  action: 'show' | 'request',
  cwd: string,
  signal: AbortSignal,
): Promise<boolean> {
  try {
    const help = await readCli(executable, ['access', action, '--help'], cwd, signal, 5_000);
    return action === 'show'
      ? /^Usage: sotto(?:\.exe)? access .*\bshow\b.*<ID>/m.test(help)
      : /^Usage: sotto(?:\.exe)? access .*\brequest\b.*<ENVIRONMENT_ID>/m.test(help);
  } catch {
    return false;
  }
}

function readCli(
  executable: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
  timeout: number,
): Promise<string> {
  if (signal.aborted || timeout <= 0) return Promise.reject(new Error('Sotto Access check stopped.'));

  return new Promise((resolve, reject) => {
    execFile(executable, args, {
      cwd,
      signal,
      timeout,
      maxBuffer: 512 * 1024,
      windowsHide: true,
    }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}
