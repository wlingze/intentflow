// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { isCancelShortcut, isSubmitShortcut, submitShortcutLabel } from './keys';

function press(init: KeyboardEventInit) {
  return new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...init });
}

describe('提交快捷键', () => {
  it('Ctrl+Enter 与 Cmd+Enter 都算提交', () => {
    expect(isSubmitShortcut(press({ ctrlKey: true }))).toBe(true);
    expect(isSubmitShortcut(press({ metaKey: true }))).toBe(true);
  });

  it('单独的 Enter 走换行，不提交', () => {
    expect(isSubmitShortcut(press({}))).toBe(false);
    expect(isSubmitShortcut(press({ shiftKey: true, ctrlKey: true }))).toBe(false);
    expect(isSubmitShortcut(press({ altKey: true, ctrlKey: true }))).toBe(false);
  });

  it('其它按键带修饰键也不算', () => {
    expect(isSubmitShortcut(press({ key: 'n', ctrlKey: true }))).toBe(false);
    expect(isSubmitShortcut(press({ key: 'Escape', ctrlKey: true }))).toBe(false);
  });

  it('输入法组合中不提交', () => {
    const event = press({ ctrlKey: true });
    Object.defineProperty(event, 'isComposing', { value: true });
    expect(isSubmitShortcut(event)).toBe(false);
  });

  it('Esc 是关闭快捷键', () => {
    expect(isCancelShortcut(press({ key: 'Escape' }))).toBe(true);
    expect(isCancelShortcut(press({}))).toBe(false);
  });
});

describe('快捷键提示', () => {
  it('macOS 显示 ⌘，其它平台显示 Ctrl', () => {
    expect(submitShortcutLabel('提交', 'MacIntel')).toBe('⌘ + Enter 提交');
    expect(submitShortcutLabel('提交', 'Win32')).toBe('Ctrl + Enter 提交');
    expect(submitShortcutLabel('提交', 'Linux x86_64')).toBe('Ctrl + Enter 提交');
  });

  it('动作名可替换', () => {
    expect(submitShortcutLabel('保存', 'MacIntel')).toBe('⌘ + Enter 保存');
  });
});
