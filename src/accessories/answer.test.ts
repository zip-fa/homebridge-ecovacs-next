import { afterEach, describe, expect, it, vi } from 'vitest';

import { answerWithin } from './answer.js';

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
