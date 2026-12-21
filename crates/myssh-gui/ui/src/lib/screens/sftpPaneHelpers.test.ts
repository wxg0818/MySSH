import { describe, expect, it } from 'vitest';
import type { FileEntryDto } from '$lib/bindings';
import { isLikelyTextFile, pathBreadcrumbs, sortFileEntries } from './sftpPaneHelpers';
import { formatTransferEta, formatTransferSpeed } from '$lib/stores/transferHistory';
import { isNarrowWorkspace } from './sftpPanel';

function entry(partial: Partial<FileEntryDto> & { name: string }): FileEntryDto {
  return {
    name: partial.name,
    path: partial.path ?? `/${partial.name}`,
    isDir: partial.isDir ?? false,
    size: partial.size ?? 0,
    modified: partial.modified ?? null
  };
}

describe('pathBreadcrumbs', () => {
  it('splits POSIX paths into clickable segments', () => {
    expect(pathBreadcrumbs('/')).toEqual([{ label: '/', path: '/' }]);
    expect(pathBreadcrumbs('/var/log/nginx')).toEqual([
      { label: '/', path: '/' },
      { label: 'var', path: '/var' },
      { label: 'log', path: '/var/log' },
      { label: 'nginx', path: '/var/log/nginx' }
    ]);
  });

  it('splits Windows drive paths', () => {
    expect(pathBreadcrumbs('C:\\Users\\deploy')).toEqual([
      { label: 'C:\\', path: 'C:\\' },
      { label: 'Users', path: 'C:\\Users' },
      { label: 'deploy', path: 'C:\\Users\\deploy' }
    ]);
  });
});

describe('sortFileEntries', () => {
  const sample = [
    entry({ name: 'b.log', size: 300, modified: 200 }),
    entry({ name: '..', isDir: true }),
    entry({ name: 'z-dir', isDir: true, modified: 100 }),
    entry({ name: 'a.txt', size: 100, modified: 300 }),
    entry({ name: 'a-dir', isDir: true, modified: 500 })
  ];

  it('keeps .. first and folders ahead of files when sorting by name', () => {
    expect(sortFileEntries(sample, 'name', 'asc').map((e) => e.name)).toEqual([
      '..',
      'a-dir',
      'z-dir',
      'a.txt',
      'b.log'
    ]);
    expect(sortFileEntries(sample, 'name', 'desc').map((e) => e.name)).toEqual([
      '..',
      'z-dir',
      'a-dir',
      'b.log',
      'a.txt'
    ]);
  });

  it('sorts files by size and modified timestamp', () => {
    expect(sortFileEntries(sample, 'size', 'desc').map((e) => e.name)).toEqual([
      '..',
      'a-dir',
      'z-dir',
      'b.log',
      'a.txt'
    ]);
    expect(sortFileEntries(sample, 'modified', 'desc').map((e) => e.name)).toEqual([
      '..',
      'a-dir',
      'z-dir',
      'a.txt',
      'b.log'
    ]);
  });
});

describe('isLikelyTextFile', () => {
  it('identifies text/config/code files vs binaries', () => {
    expect(isLikelyTextFile('application.yml')).toBe(true);
    expect(isLikelyTextFile('Dockerfile')).toBe(true);
    expect(isLikelyTextFile('.env')).toBe(true);
    expect(isLikelyTextFile('app.jar')).toBe(false);
    expect(isLikelyTextFile('archive.tar.gz')).toBe(false);
    expect(isLikelyTextFile('photo.PNG')).toBe(false);
  });
});

describe('transfer speed, ETA and narrow workspace breakpoint', () => {
  it('formats transfer speed and remaining time', () => {
    expect(formatTransferSpeed(0, 1000)).toBeNull();
    expect(formatTransferSpeed(1024 * 1024, 1000)).toBe('1.0 MB/s');
    expect(formatTransferEta(500, 1000, 2000)).toBe('2s');
    expect(formatTransferEta(1000, 1000, 2000)).toBeNull();
  });

  it('switches to narrow single-view mode below 768px', () => {
    expect(isNarrowWorkspace(0)).toBe(false);
    expect(isNarrowWorkspace(767)).toBe(true);
    expect(isNarrowWorkspace(768)).toBe(false);
  });
});
