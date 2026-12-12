// Colours for the snippet editor's command field (2026-12-11): the command word of
// each pipeline step, and each `{{param}}`. Everything else stays plain. A
// display aid only — the text itself is never changed.

export type CommandSegment = { text: string; kind: 'cmd' | 'param' | 'plain' };

// A param, a redirect such as `2>&1` (not an operator), an operator that starts a
// new step, blank space, a word (up to a param or an operator), or any single
// character left over.
const TOKEN = /\{\{[^{}\n]*\}\}|\d*[<>]+&\d*|&&|\|\||[|;\n&]|[ \t]+|(?:(?!\{\{)[^\s|;&])+|[\s\S]/g;

export function highlightCommand(command: string): CommandSegment[] {
  const out: CommandSegment[] = [];
  let expectCommand = true;
  const push = (text: string, kind: CommandSegment['kind']): void => {
    const last = out[out.length - 1];
    if (last && last.kind === kind && kind === 'plain') last.text += text;
    else out.push({ text, kind });
  };
  for (const [token] of command.matchAll(TOKEN)) {
    if (token.startsWith('{{') && token.endsWith('}}') && token.length >= 4) {
      push(token, 'param');
      expectCommand = false;
    } else if (/^(?:&&|\|\||[|;\n&])$/.test(token)) {
      push(token, 'plain');
      expectCommand = true;
    } else if (/^[ \t]+$/.test(token)) {
      push(token, 'plain');
    } else if (expectCommand && !/^\w+=/.test(token)) {
      // `VAR=value cmd`: the assignment is not the command.
      push(token, 'cmd');
      expectCommand = false;
    } else {
      push(token, 'plain');
    }
  }
  return out;
}
