import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// A sheet is a fixed-width panel. A grid's implicit column grows to fit its widest child, so one
// long unbreakable thing (a proposal title on a button) once made the chat wider than the
// window and pushed Send and Close off the side. These rules keep that from coming back.
const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (selector: string) => {
  const m = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, s]) => s!.trim() === selector);
  if (!m) throw new Error(`no rule for ${selector}`);
  return m[2]!;
};

describe('sheets', () => {
  it('sit in an app shell that a wide row cannot widen either', () => {
    expect(rule('.shell')).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  });

  it('cannot be widened by their content', () => {
    expect(rule('.sheet')).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    expect(rule('.chat')).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    expect(rule('.chat .msg')).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  });

  it('keep the chat’s message box in view: only the messages scroll', () => {
    expect(rule('.sheet.chat-sheet')).toMatch(/grid-template-rows:\s*auto\s+minmax\(0,\s*1fr\)\s+auto/);
    expect(rule('.sheet.chat-sheet')).toMatch(/overflow:\s*hidden/);
    expect(rule('.chat')).toMatch(/overflow-y:\s*auto/);
    expect(rule('.chat')).toMatch(/min-height:\s*0/);
  });

  it('wrap the buttons inside a chat bubble', () => {
    expect(rule('.chat .msg .btn')).toMatch(/white-space:\s*normal/);
    expect(rule('.chat .review .t')).toMatch(/overflow-wrap:\s*anywhere/);
  });
});
