// Thin typed wrappers over the generated command bindings (tech-gui.md §3.5).
// Components call these, never `invoke` directly.

import { commands } from '$lib/bindings';
import type {
  ConfirmHostKeyInput,
  ConflictPolicyDto,
  EditableFileVersionDto,
  EditableTextFileDto,
  FileEntryDto,
  HostDto,
  HostGroupDto,
  HostInputDto,
  HostKeyChangeDto,
  HostKeyUpdateDto,
  HostKeyUpdateErrorCodeDto,
  ImportPreviewDto,
  ImportResultDto,
  ImportSourceDto,
  JumpCandidateDto,
  SnippetDto,
  SnippetTemplateDto,
  TerminalOpenDto,
  TraySupportDto,
  UpdateConfigDto,
  UpdateInfoDto,
  WriteFileResultDto
} from '$lib/bindings';

export class SftpOpenError extends Error {
  readonly hostKey: HostKeyChangeDto | null;
  constructor(message: string, hostKey: HostKeyChangeDto | null) {
    super(message);
    this.name = 'SftpOpenError';
    this.hostKey = hostKey;
  }
}

export class HostKeyUpdateError extends Error {
  readonly code: HostKeyUpdateErrorCodeDto | 'transport';
  readonly backupPath: string | null;
  constructor(
    code: HostKeyUpdateErrorCodeDto | 'transport',
    message: string,
    backupPath: string | null = null
  ) {
    super(message);
    this.name = 'HostKeyUpdateError';
    this.code = code;
    this.backupPath = backupPath;
  }
}

export async function listHosts(): Promise<HostDto[]> {
  const res = await commands.listHosts();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Set a host's dashboard group (`null`: none) and tags; reload the hosts after. */
export async function setHostMeta(name: string, groupId: string | null, tags: string[]): Promise<void> {
  const res = await commands.setHostMeta(name, groupId, tags);
  if (res.status === 'error') throw new Error(res.error.message);
}

export async function listHostGroups(): Promise<HostGroupDto[]> {
  const res = await commands.listHostGroups();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data ?? [];
}

export async function saveHostGroup(group: HostGroupDto): Promise<HostGroupDto[]> {
  const res = await commands.saveHostGroup(group);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

export async function deleteHostGroup(id: string): Promise<HostGroupDto[]> {
  const res = await commands.deleteHostGroup(id);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Reload hosts from disk and (re)start the pollers; broadcasts `hosts-loaded`. */
export async function reloadHosts(): Promise<void> {
  const res = await commands.reloadHosts();
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Add or edit a manual host in `hosts.toml`. Call `reloadHosts` after to refresh. */
export async function saveHost(input: HostInputDto, previousName?: string): Promise<void> {
  const res = await commands.saveHost(input, previousName ?? null);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Test an unsaved host form with a real SSH authentication, without persisting it. */
export async function testHostConnection(input: HostInputDto): Promise<void> {
  const res = await commands.testHostConnection(input);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** List deduplicated ProxyJump candidates (known hosts excluding `excludeHost` + history). */
export async function listJumpCandidates(excludeHost?: string): Promise<JumpCandidateDto[]> {
  const res = await commands.listJumpCandidates(excludeHost ?? null);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Validate a draft ProxyJump spec via `resolve_chain`; returns resolved hop names. */
export async function validateJumpSpec(
  targetName: string,
  targetHostname: string,
  targetUser: string,
  targetPort: number,
  proxyJump: string
): Promise<string[]> {
  const res = await commands.validateJumpSpec(
    targetName,
    targetHostname,
    targetUser,
    targetPort,
    proxyJump
  );
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Persist a manually entered ProxyJump value into the shared history file. */
export async function rememberJumpHost(value: string): Promise<void> {
  const res = await commands.rememberJumpHost(value);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Remove one entry from the shared ProxyJump history file. */
export async function forgetJumpHost(value: string): Promise<void> {
  const res = await commands.forgetJumpHost(value);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Delete a manual host by name. A missing / SSH-config name is a no-op success. */
export async function deleteHost(name: string): Promise<void> {
  const res = await commands.deleteHost(name);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Clone a host into `<name>-Copy`, preserving its backend-only settings and secrets. */
export async function cloneHost(name: string): Promise<void> {
  const res = await commands.cloneHost(name);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Read a saved host password for an opened edit form or an already-confirmed copy. */
export async function hostPassword(name: string): Promise<string> {
  const res = await commands.hostPassword(name);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Parse one or more files/directories into a backend-staged import preview. */
export async function previewHostImport(
  paths: string[],
  source: ImportSourceDto
): Promise<ImportPreviewDto> {
  const res = await commands.previewHostImport(paths, source);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Commit selected candidates from a staged preview into `hosts.toml`. */
export async function confirmHostImport(
  previewId: string,
  selectedIndices: number[],
  conflictPolicy: ConflictPolicyDto
): Promise<ImportResultDto> {
  const res = await commands.confirmHostImport(previewId, selectedIndices, conflictPolicy);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Discard a staged import preview when the dialog closes without confirming. */
export async function cancelHostImport(previewId: string): Promise<void> {
  const res = await commands.cancelHostImport(previewId);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Read the saved snippets from the shared `snippets.toml`. */
export async function listSnippets(): Promise<SnippetDto[]> {
  const res = await commands.listSnippets();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** A terminal-run template's command, values quoted, ready to type at a prompt. */
export async function renderSnippetTemplate(
  key: string,
  params: Record<string, string>
): Promise<string> {
  const res = await commands.renderSnippetTemplate(key, params);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** The built-in snippet templates; run one by its `key`. */
export async function listSnippetTemplates(): Promise<SnippetTemplateDto[]> {
  const res = await commands.listSnippetTemplates();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data ?? [];
}

/** Upsert one snippet by name and persist the whole list. */
export async function saveSnippet(snippet: SnippetDto): Promise<void> {
  const res = await commands.saveSnippet(snippet);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Delete the snippet named `name` and persist. */
export async function deleteSnippet(name: string): Promise<void> {
  const res = await commands.deleteSnippet(name);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Run a snippet on one or more hosts; results arrive as `snippet-result` events. */
export async function executeSnippet(
  snippetName: string,
  hostNames: string[],
  params: Record<string, string>
): Promise<void> {
  const res = await commands.executeSnippet(snippetName, hostNames, params);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Open a terminal for `hostName` and return its session id and loopback WS URL. */
export async function terminalOpen(
  hostName: string,
  cols: number,
  rows: number
): Promise<TerminalOpenDto> {
  const res = await commands.terminalOpen(hostName, cols, rows);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Send keystrokes (UTF-8 bytes) to a terminal. */
export async function terminalWrite(sessionId: number, data: number[]): Promise<void> {
  const res = await commands.terminalWrite(sessionId, data);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Reflow a terminal to `cols` x `rows`. */
export async function terminalResize(sessionId: number, cols: number, rows: number): Promise<void> {
  const res = await commands.terminalResize(sessionId, cols, rows);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Close a terminal and its connection. Idempotent for an already-closed id. */
export async function terminalClose(sessionId: number): Promise<void> {
  const res = await commands.terminalClose(sessionId);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Open an SFTP session for `hostName`; returns the public session id the sftp_*
 *  wrappers use, and the tab's `sftp-*` events carry (tech-gui.md §3.4/§4.2). */
export async function sftpOpen(hostName: string): Promise<number> {
  const res = await commands.sftpOpen(hostName);
  if (res.status === 'error') {
    throw new SftpOpenError(res.error.message, res.error.hostKey ?? null);
  }
  return res.data;
}

/** List a remote directory; the result arrives as `sftp-dir-listed`. */
export async function sftpList(sessionId: number, path: string): Promise<void> {
  const res = await commands.sftpList(sessionId, path);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Check which of the given remote paths currently exist on the server. */
export async function sftpExistingPaths(sessionId: number, paths: string[]): Promise<string[]> {
  const res = await commands.sftpExistingPaths(sessionId, paths);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Upload a local file or folder to a remote path; returns the backend transfer id. */
export async function sftpUpload(sessionId: number, local: string, remote: string): Promise<number> {
  const res = await commands.sftpUpload(sessionId, local, remote);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Download a remote file or folder to a local path; returns the backend transfer id. */
export async function sftpDownload(
  sessionId: number,
  local: string,
  remote: string
): Promise<number> {
  const res = await commands.sftpDownload(sessionId, local, remote);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Create a remote directory; completion arrives as `sftp-op-done`. */
export async function sftpMkdir(sessionId: number, path: string): Promise<void> {
  const res = await commands.sftpMkdir(sessionId, path);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Rename / move a remote path; completion arrives as `sftp-op-done`. */
export async function sftpRename(sessionId: number, from: string, to: string): Promise<void> {
  const res = await commands.sftpRename(sessionId, from, to);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Delete a remote file (or empty directory); completion arrives as `sftp-op-done`. */
export async function sftpDelete(sessionId: number, path: string): Promise<void> {
  const res = await commands.sftpDelete(sessionId, path);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Request a remote file preview; the bytes arrive as `file-preview`. */
export async function sftpPreview(sessionId: number, path: string): Promise<void> {
  const res = await commands.sftpPreview(sessionId, path);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Read a full remote UTF-8 text file (up to 1 MiB) and its version fingerprint for inline editing. */
export async function sftpReadFile(sessionId: number, path: string): Promise<EditableTextFileDto> {
  const res = await commands.sftpReadFile(sessionId, path);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Overwrite a remote UTF-8 text file from inline editing (up to 1 MiB). */
export async function sftpWriteFile(
  sessionId: number,
  path: string,
  content: string,
  expectedVersion: EditableFileVersionDto | null = null
): Promise<WriteFileResultDto> {
  const res = await commands.sftpWriteFile(sessionId, path, content, expectedVersion);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Cancel all transfers in the session. */
export async function sftpCancel(sessionId: number): Promise<void> {
  const res = await commands.sftpCancel(sessionId);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Cancel a single transfer without affecting queued transfers in this session. */
export async function sftpCancelTransfer(sessionId: number, transferId: number): Promise<void> {
  const res = await commands.sftpCancelTransfer(sessionId, transferId);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Pause a single transfer at its next chunk/file boundary. */
export async function sftpPauseTransfer(sessionId: number, transferId: number): Promise<void> {
  const res = await commands.sftpPauseTransfer(sessionId, transferId);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Resume a previously paused transfer. */
export async function sftpResumeTransfer(sessionId: number, transferId: number): Promise<void> {
  const res = await commands.sftpResumeTransfer(sessionId, transferId);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Close an SFTP session and its connection. Idempotent for an already-closed id. */
export async function sftpClose(sessionId: number): Promise<void> {
  const res = await commands.sftpClose(sessionId);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** List a local directory (returns directly — no event). */
export async function listLocalDir(path: string): Promise<FileEntryDto[]> {
  const res = await commands.listLocalDir(path);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** The roots the local pane can switch to: drive letters on Windows, `/` elsewhere. */
export async function listLocalRoots(): Promise<string[]> {
  return commands.listLocalRoots();
}

/** Read up to 4 KiB of a local file as UTF-8 for preview. */
export async function previewLocalFile(path: string): Promise<string> {
  const res = await commands.previewLocalFile(path);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Read a full local UTF-8 text file (up to 1 MiB) and its version fingerprint for inline editing. */
export async function readLocalFile(path: string): Promise<EditableTextFileDto> {
  const res = await commands.readLocalFile(path);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Overwrite a local UTF-8 text file from inline editing (up to 1 MiB). */
export async function writeLocalFile(
  path: string,
  content: string,
  expectedVersion: EditableFileVersionDto | null = null
): Promise<WriteFileResultDto> {
  const res = await commands.writeLocalFile(path, content, expectedVersion);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Reveal a local file in Finder / Explorer (or open its parent folder if moved). */
export async function revealLocalPath(path: string): Promise<void> {
  const res = await commands.revealLocalPath(path);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Start auto SSH-key setup for a host; progress + the outcome arrive as `key-setup-*`
 *  events (tech-gui.md §4.2). Fire-and-forget — only an unknown host rejects here. */
export async function startKeySetup(hostName: string): Promise<void> {
  const res = await commands.startKeySetup(hostName);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Start (or restart) a host's tunnel; its progress arrives as `tunnel-status-changed`
 *  (tech-gui.md §4.2). Rejects an unknown host or one without port forwards. */
export async function tunnelStart(hostName: string): Promise<void> {
  const res = await commands.tunnelStart(hostName);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Stop a host's tunnel; a no-op when none runs. */
export async function tunnelStop(hostName: string): Promise<void> {
  const res = await commands.tunnelStop(hostName);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Paste into the focused terminal through the webview's own paste, for the Ctrl+Shift+V
 *  WebKitGTK misses under a non-Latin layout. */
export async function terminalPaste(): Promise<void> {
  const res = await commands.terminalPaste();
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Minimize and close to the tray, or not; resolves to what this desktop allows. */
export async function setTrayBehavior(
  minimizeToTray: boolean,
  closeToTray: boolean
): Promise<TraySupportDto> {
  const res = await commands.setTrayBehavior(minimizeToTray, closeToTray);
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Force an immediate metric poll of every host (tech-gui.md §4.2). */
export async function refreshMetrics(): Promise<void> {
  const res = await commands.refreshMetrics();
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Wake a single host's SSH metrics poller after a host key change. */
export async function refreshHostMetrics(name: string): Promise<void> {
  const res = await commands.refreshHostMetrics(name);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Confirm and atomically persist a verified changed host key. */
export async function trustChangedHostKey(
  input: ConfirmHostKeyInput
): Promise<HostKeyUpdateDto> {
  let res;
  try {
    res = await commands.trustChangedHostKey(input);
  } catch (err) {
    throw new HostKeyUpdateError(
      'transport',
      err instanceof Error ? err.message : 'No save result received; please re-check'
    );
  }
  if (res.status === 'error') {
    throw new HostKeyUpdateError(
      res.error.code,
      res.error.message,
      res.error.backupPath ?? null
    );
  }
  return res.data;
}

/** Check GitHub for a newer release; `null` means up to date (tech-gui.md §4.2). */
export async function checkUpdate(): Promise<UpdateInfoDto | null> {
  const res = await commands.checkUpdate();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Download and install the latest desktop bundle (tech-gui.md §4.3). Fully wired once
 *  Stage 5 configures the updater endpoints; until then it reports "not available yet". */
export async function installUpdate(): Promise<void> {
  const res = await commands.installUpdate();
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Read the update-checker preferences from the shared config (tech-gui.md §4.3). */
export async function loadUpdateConfig(): Promise<UpdateConfigDto> {
  const res = await commands.loadUpdateConfig();
  if (res.status === 'error') throw new Error(res.error.message);
  return res.data;
}

/** Persist the update-checker preferences to the shared config (tech-gui.md §4.3). */
export async function saveUpdateConfig(config: UpdateConfigDto): Promise<void> {
  const res = await commands.saveUpdateConfig(config);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Decrypt an identity file with `passphrase` and cache it for this process. */
export async function unlockIdentity(keyPath: string, passphrase: string): Promise<void> {
  const res = await commands.unlockIdentity(keyPath, passphrase);
  if (res.status === 'error') throw new Error(res.error.message);
}

/** Answer a login's password prompt; `null` cancels the login. */
export async function answerPassword(requestId: number, password: string | null): Promise<void> {
  const res = await commands.answerPassword(requestId, password);
  if (res.status === 'error') throw new Error(res.error.message);
}
