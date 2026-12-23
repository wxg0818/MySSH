import type {
  ConflictKindDto,
  ConflictPolicyDto,
  HostGroupDto,
  ImportCandidateDto,
  ImportSourceDto
} from '$lib/bindings';

export interface ImportRowView {
  candidate: ImportCandidateDto;
  isConflict: boolean;
  blockedBySkip: boolean;
  renamedTo: string | null;
  conflictLabel: string;
}

export interface ImportSummaryView {
  willImportCount: number;
  renamedCount: number;
  conflictSkippedCount: number;
  totalSkippedCount: number;
  newGroups: string[];
}

export function sourceDisplayLabel(sources: readonly ImportSourceDto[]): string {
  if (sources.length === 0) return '未识别';
  const labels = sources.map((s) => {
    if (s === 'xshell') return 'Xshell';
    if (s === 'sshConfig') return 'OpenSSH Config';
    return '自动识别';
  });
  return labels.join(' + ');
}

export function conflictBadgeText(conflict: ConflictKindDto, policy: ConflictPolicyDto): string {
  if (conflict === 'none') return '新增';
  if (policy === 'rename') return '自动重命名';
  if (conflict === 'existingManual') return '同名冲突 · 将跳过';
  if (conflict === 'existingSshConfig') return 'SSH Config 同名 · 将跳过';
  return '批内重名 · 将跳过';
}

/**
 * Compute per-row display state and live rename targets matching the backend
 * `apply_import_to_file` algorithm.
 */
export function computeImportRows(
  candidates: readonly ImportCandidateDto[],
  policy: ConflictPolicyDto,
  existingHostNames: readonly string[]
): ImportRowView[] {
  const occupied = new Set(existingHostNames);

  return candidates.map((candidate) => {
    const isConflict = candidate.conflict !== 'none';
    const blockedBySkip = isConflict && policy === 'skip';
    let renamedTo: string | null = null;

    if (!isConflict) {
      occupied.add(candidate.name);
    } else if (policy === 'rename') {
      let n = 2;
      let target = `${candidate.name} (${n})`;
      while (occupied.has(target)) {
        n += 1;
        target = `${candidate.name} (${n})`;
      }
      renamedTo = target;
      occupied.add(target);
    }

    return {
      candidate,
      isConflict,
      blockedBySkip,
      renamedTo,
      conflictLabel: conflictBadgeText(candidate.conflict, policy)
    };
  });
}

/**
 * Compute live summary counts and the exact new groups that will be created
 * (never counting empty groups whose hosts are all unchecked or skipped).
 */
export function computeImportSummary(
  rows: readonly ImportRowView[],
  selectedIndices: ReadonlySet<number>,
  existingGroups: readonly HostGroupDto[],
  baseSkippedCount: number
): ImportSummaryView {
  const existingGroupLower = new Set(existingGroups.map((g) => g.name.toLowerCase()));
  const newGroupsMap = new Map<string, string>();

  let willImportCount = 0;
  let renamedCount = 0;
  let conflictSkippedCount = 0;
  let uncheckedSkippedCount = 0;

  for (const row of rows) {
    if (row.blockedBySkip) {
      conflictSkippedCount += 1;
      continue;
    }
    if (!selectedIndices.has(row.candidate.index)) {
      uncheckedSkippedCount += 1;
      continue;
    }
    willImportCount += 1;
    if (row.renamedTo !== null) {
      renamedCount += 1;
    }
    const groupName = row.candidate.groupName;
    if (groupName) {
      const key = groupName.toLowerCase();
      if (!existingGroupLower.has(key) && !newGroupsMap.has(key)) {
        newGroupsMap.set(key, groupName);
      }
    }
  }

  return {
    willImportCount,
    renamedCount,
    conflictSkippedCount,
    totalSkippedCount: baseSkippedCount + conflictSkippedCount + uncheckedSkippedCount,
    newGroups: Array.from(newGroupsMap.values())
  };
}
