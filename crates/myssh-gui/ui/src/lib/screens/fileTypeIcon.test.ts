import { describe, expect, it } from 'vitest';
import { isEditableFile, MAX_INLINE_EDIT_BYTES } from './fileTypeIcon';

describe('isEditableFile', () => {
  it('allows text, config, script, and extensionless files within the size cap', () => {
    expect(isEditableFile('application-dev.yml', false, 2300)).toBe(true);
    expect(isEditableFile('Dockerfile', false, 512)).toBe(true);
    expect(isEditableFile('deploy.sh', false, 1024)).toBe(true);
    expect(isEditableFile('nginx.conf', false, 4096)).toBe(true);
    expect(isEditableFile('server.log', false, 8192)).toBe(true);
    expect(isEditableFile('README', false, 128)).toBe(true);
    expect(isEditableFile('exact-limit.yml', false, MAX_INLINE_EDIT_BYTES)).toBe(true);
  });

  it('rejects directories, known binary extensions, and oversized files', () => {
    expect(isEditableFile('config', true, 0)).toBe(false);
    expect(isEditableFile('agent-server_ga25.tar', false, 1024)).toBe(false);
    expect(isEditableFile('backup.tar.gz', false, 1024)).toBe(false);
    expect(isEditableFile('logo.png', false, 1024)).toBe(false);
    expect(isEditableFile('app.jar', false, 1024)).toBe(false);
    expect(isEditableFile('cert.p12', false, 1024)).toBe(false);
    expect(isEditableFile('huge.yml', false, MAX_INLINE_EDIT_BYTES + 1)).toBe(false);
  });
});
