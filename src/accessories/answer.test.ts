import { afterEach, describe, expect, it, vi } from 'vitest';

import { answersCommands, answerWithin } from './answer.js';

describe('answerWithin', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('answers when the work is done', async () => {
    const late = vi.fn();

    await expect(answerWithin(async () => {}, late)).resolves.toBeUndefined();
    expect(late).not.toHaveBeenCalled();
  });

  it('passes a prompt failure on', async () => {
    const late = vi.fn();

    await expect(
      answerWithin(() => Promise.reject(new Error('no')), late),
    ).rejects.toThrow('no');
    expect(late).not.toHaveBeenCalled();
  });

  it('answers after 8 s and only logs a later failure', async () => {
    vi.useFakeTimers();
    const late = vi.fn();
    let fail: (err: Error) => void = () => {};
    const work = new Promise<void>((_, reject) => {
      fail = reject;
    });
    const answer = answerWithin(() => work, late);

    await vi.advanceTimersByTimeAsync(8_000);
    await expect(answer).resolves.toBeUndefined();

    fail(new Error('too late'));
    await vi.advanceTimersByTimeAsync(0);
    expect(late).toHaveBeenCalledWith(new Error('too late'));
  });
});

describe('answersCommands', () => {
  it('is true from Homebridge 2.5.1 on', () => {
    expect(answersCommands('2.5.0')).toBe(false);
    expect(answersCommands('2.0.2-alpha.3')).toBe(false);
    expect(answersCommands('2.5.1')).toBe(true);
    expect(answersCommands('2.6.0-beta.2')).toBe(true);
    expect(answersCommands('3.0.0')).toBe(true);
  });
});
