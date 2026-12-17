import { describe, expect, it } from 'vitest';
import { highlightPreview } from './previewHighlight';

describe('preview line endings', () => {
  it.each(['file.yml', 'readme.md', 'notes.txt'])('preserves line count for %s', (path) => {
    const text = '# comment\nkey: value\n\nend\n';
    const expected = highlightPreview(path, text);
    expect(highlightPreview(path, text.replaceAll('\n', '\r\n'))).toEqual(expected);
    expect(highlightPreview(path, text.replaceAll('\n', '\r'))).toEqual(expected);
  });
});
