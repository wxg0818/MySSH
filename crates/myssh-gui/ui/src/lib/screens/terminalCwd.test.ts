import { describe, expect, it } from 'vitest';
import {
  defaultHomeDir,
  isCdErrorOutput,
  normalizePosixPath,
  parseCdCommand,
  parseOsc633Cwd,
  parseOsc7Path,
  parsePromptCwd,
  resolveCdTarget
} from './terminalCwd';

describe('terminalCwd', () => {
  it('normalizes POSIX paths', () => {
    expect(normalizePosixPath('/usr/local/')).toBe('/usr/local');
    expect(normalizePosixPath('/usr/local/../bin/./app')).toBe('/usr/bin/app');
    expect(normalizePosixPath('/../../')).toBe('/');
    expect(normalizePosixPath('relative/path')).toBeNull();
  });

  it('infers default home dir from login user', () => {
    expect(defaultHomeDir('root')).toBe('/root');
    expect(defaultHomeDir('deploy')).toBe('/home/deploy');
    expect(defaultHomeDir(undefined)).toBe('/');
  });

  it('parses OSC 7 and OSC 633 CWD payloads', () => {
    expect(parseOsc7Path('file://web-1/usr/local')).toBe('/usr/local');
    expect(parseOsc7Path('file:///data/my%20folder/')).toBe('/data/my folder');
    expect(parseOsc7Path('http://example.com/a')).toBeNull();
    expect(parseOsc633Cwd('P;Cwd=/var/log/nginx')).toBe('/var/log/nginx');
    expect(parseOsc633Cwd('P;Cwd=/data/a\\x20b')).toBe('/data/a b');
    expect(parseOsc633Cwd('C')).toBeNull();
  });

  it('extracts CWD from common bash/zsh prompts', () => {
    expect(parsePromptCwd('citc@prod-1:/usr/local$ ', '/home/citc')).toBe('/usr/local');
    expect(parsePromptCwd('root@web-1:~/logs# ', '/root')).toBe('/root/logs');
    expect(parsePromptCwd('root@web-1:~# ', '/root')).toBe('/root');
    expect(parsePromptCwd('[root@web-1 /var/log]# ', '/root')).toBe('/var/log');
    expect(parsePromptCwd('random log line without prompt', '/root')).toBeNull();
  });

  it('parses and resolves cd commands', () => {
    expect(parseCdCommand('cd /usr/local')).toBe('/usr/local');
    expect(parseCdCommand('cd "/data/my app" && ls')).toBe('/data/my app');
    expect(parseCdCommand('cd')).toBe('~');
    expect(parseCdCommand('cd $HOME/bin')).toBeNull();
    expect(parseCdCommand('echo cd /tmp')).toBeNull();

    expect(resolveCdTarget('/root', '/usr/local', '/root', null)).toBe('/usr/local');
    expect(resolveCdTarget('/usr/local', 'bin', '/root', null)).toBe('/usr/local/bin');
    expect(resolveCdTarget('/usr/local/bin', '..', '/root', null)).toBe('/usr/local');
    expect(resolveCdTarget('/usr/local', '~', '/home/citc', null)).toBe('/home/citc');
    expect(resolveCdTarget('/usr/local', '-', '/root', '/var/log')).toBe('/var/log');
  });

  it('detects cd error outputs', () => {
    expect(isCdErrorOutput('bash: cd: /nope: No such file or directory')).toBe(true);
    expect(isCdErrorOutput('bash: cd: /etc/hosts: Not a directory')).toBe(true);
    expect(isCdErrorOutput('citc@host:/usr/local$ ')).toBe(false);
  });
});
