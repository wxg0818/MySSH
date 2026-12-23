import { describe, expect, it } from 'vitest';
import type { HostGroupDto, ImportCandidateDto } from '$lib/bindings';
import { computeImportRows, computeImportSummary, sourceDisplayLabel } from './hostImport';

function makeCandidate(
  index: number,
  name: string,
  conflict: ImportCandidateDto['conflict'],
  groupName?: string
): ImportCandidateDto {
  return {
    index,
    name,
    hostname: `10.0.0.${index + 1}`,
    user: 'deploy',
    port: 22,
    groupName,
    hasKey: false,
    hasProxyJump: false,
    conflict,
    origin: `${name}.xsh`
  };
}

describe('hostImport preview helpers', () => {
  const existingGroups: HostGroupDto[] = [
    { id: 'g1', name: 'Prod', icon: 'folder', color: 'slate' }
  ];

  it('skips conflicting rows by default and never counts empty new groups', () => {
    const candidates = [
      makeCandidate(0, 'web-1', 'existingManual', 'SkippedOnlyGroup'),
      makeCandidate(1, 'api-1', 'none', 'prod'),
      makeCandidate(2, 'api-1', 'duplicateInBatch', 'BatchDupGroup'),
      makeCandidate(3, 'qa-1', 'none', 'QA')
    ];

    const rows = computeImportRows(candidates, 'skip', ['web-1']);
    expect(rows[0].blockedBySkip).toBe(true);
    expect(rows[1].blockedBySkip).toBe(false);
    expect(rows[2].blockedBySkip).toBe(true);

    // Uncheck qa-1 as well -> QA should not appear in newGroups.
    const summary = computeImportSummary(rows, new Set([0, 1, 2]), existingGroups, 1);
    expect(summary.willImportCount).toBe(1);
    expect(summary.conflictSkippedCount).toBe(2);
    expect(summary.totalSkippedCount).toBe(4); // 1 base + 2 conflict + 1 unchecked
    expect(summary.newGroups).toEqual([]);
  });

  it('computes collision-free rename targets and creates groups for renamed rows', () => {
    const candidates = [
      makeCandidate(0, 'web-1', 'existingManual', '生产 / 华东'),
      makeCandidate(1, 'web-1', 'duplicateInBatch', '测试环境')
    ];

    const rows = computeImportRows(candidates, 'rename', ['web-1', 'web-1 (2)']);
    expect(rows[0].renamedTo).toBe('web-1 (3)');
    expect(rows[1].renamedTo).toBe('web-1 (4)');

    const summary = computeImportSummary(rows, new Set([0, 1]), existingGroups, 0);
    expect(summary.willImportCount).toBe(2);
    expect(summary.renamedCount).toBe(2);
    expect(summary.newGroups).toEqual(['生产 / 华东', '测试环境']);
  });

  it('formats detected source labels', () => {
    expect(sourceDisplayLabel(['xshell'])).toBe('Xshell');
    expect(sourceDisplayLabel(['xshell', 'sshConfig'])).toBe('Xshell + OpenSSH Config');
  });
});
