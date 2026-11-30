import { describe, expect, it, vi } from 'vitest';

import { brief, changes, detailed } from './log.js';

describe('log', () => {
  it('shows debug lines at info when detailed', () => {
    const log = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
    const loud = detailed(log);

    loud.debug('hello');
    loud.warn('careful');

    expect(log.info).toHaveBeenCalledWith('[debug] hello');
    expect(log.debug).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledWith('careful');
  });

  it('keeps values short', () => {
    expect(brief({ a: 1n })).toBe('{"a":"1"}');
    expect(brief(undefined)).toBe('undefined');
    expect(brief('x'.repeat(1000))).toHaveLength(601);
  });

  it('names what changed', () => {
    expect(
      changes(
        { activity: 'idle', battery: 80, rooms: [1] },
        { activity: 'cleaning', battery: 80, rooms: [1] },
      ),
    ).toBe('activity "idle" → "cleaning"');
    expect(changes({ map: 'a'.repeat(80) }, { map: 'b' })).toBe('map changed');
  });
});
