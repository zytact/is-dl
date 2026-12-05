import { describe, expect, test } from 'vite-plus/test';
import { detectAiAgentSignals, emptyAiAgentSignals } from './ai-agent-detector.ts';

describe('detectAiAgentSignals', () => {
  test('detects named coding-agent tools case-insensitively', () => {
    const signals = detectAiAgentSignals({
      title: 'Software Engineer',
      requirementsText: 'Required experience using claude code, Cursor, and OpenCode.',
      descriptionText: null,
    });

    expect(signals.detected).toBe(true);
    expect(signals.confidence).toBe('high');
    expect(signals.requirementStrength).toBe('required');
    expect(signals.tools).toContain('Claude Code');
    expect(signals.tools).toContain('Cursor');
    expect(signals.tools).toContain('OpenCode');
    expect(signals.categories).toContain('tool');
    expect(signals.snippets[0]?.source).toBe('requirements');
  });

  test('does not detect bare Codex', () => {
    const signals = detectAiAgentSignals({
      title: 'Codex Platform Engineer',
      requirementsText: 'Maintain an internal codex of service patterns.',
      descriptionText: null,
    });

    expect(signals.detected).toBe(false);
  });

  test('detects contextual Codex', () => {
    const signals = detectAiAgentSignals({
      title: 'Backend Engineer',
      requirementsText: 'Experience with OpenAI Codex or Codex CLI required.',
      descriptionText: null,
    });

    expect(signals.detected).toBe(true);
    expect(signals.confidence).toBe('high');
    expect(signals.tools).toContain('OpenAI Codex');
  });

  test('detects bare Claude as low generic tooling', () => {
    const signals = detectAiAgentSignals({
      title: null,
      requirementsText: null,
      descriptionText: 'We use Claude for internal workflows.',
    });

    expect(signals.detected).toBe(true);
    expect(signals.confidence).toBe('low');
    expect(signals.tools).toEqual(['Claude']);
    expect(signals.categories).toEqual(['generic_ai_tooling']);
  });

  test('requires dev context for non-tool agentic phrases', () => {
    const supportSignals = detectAiAgentSignals({
      title: 'AI Agent Product Manager',
      requirementsText: 'Build customer support AI agents for sales teams.',
      descriptionText: null,
    });
    const codingSignals = detectAiAgentSignals({
      title: 'Software Engineer',
      requirementsText: 'Build AI-assisted development workflows and agentic coding systems.',
      descriptionText: null,
    });

    expect(supportSignals.detected).toBe(false);
    expect(codingSignals.detected).toBe(true);
    expect(codingSignals.categories).toContain('agentic_workflow');
  });

  test.each([
    'Continue improving the React frontend. Then continue writing code.',
    'Responsibilities: Continue to build our React and TypeScript APIs.',
    '(Continue improving our Python backend and code quality)',
    '- Continue owning the TypeScript build',
    '1) Continue improving our Python backend services.',
    'You will Continue to own the frontend.',
    'Continue polishing mouse cursor states in the React frontend.',
  ])('ignores plain English Continue and mouse cursor mentions: %s', (requirementsText) => {
    expect(detectAiAgentSignals({ title: null, requirementsText, descriptionText: null })).toEqual(
      emptyAiAgentSignals(),
    );
  });

  test.each([
    'Use Continue in IDE coding workflows.',
    'Experience with Cursor, Continue or Cline for coding.',
    'Tools we use:\n- Cursor\n- Continue\nfor coding with AI agents',
    'Continue.dev experience for IDE coding is a plus.',
    'Experience with continue.dev in VS Code.',
    'Tools: Continue or Cline for coding.',
    'AI coding assistants (e.g. Continue or Cody) in the IDE.',
    'IDE assistants:\n- Continue (VS Code extension)\n- Copilot',
  ])('finds the Continue coding tool: %s', (requirementsText) => {
    expect(
      detectAiAgentSignals({ title: null, requirementsText, descriptionText: null }).tools,
    ).toContain('Continue');
  });

  test('boosts confidence with requirement strength', () => {
    const signals = detectAiAgentSignals({
      title: 'Software Engineer',
      requirementsText: 'Required experience with AI-assisted development in TypeScript.',
      descriptionText: null,
    });

    expect(signals.requirementStrength).toBe('required');
    expect(signals.confidence).toBe('high');
  });
});
