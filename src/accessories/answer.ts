/**
 * Home controllers give up on a command that takes more than about ten
 * seconds, while one Ecovacs cloud round trip alone may take fifteen. A
 * command is answered once it is done or after this long, whichever is first;
 * a late failure is only logged.
 */
const ANSWER_MS = 8_000;

export async function answerWithin(
  work: () => Promise<void> | void,
  onLateFailure: (err: Error) => void,
): Promise<void> {
  const running = Promise.resolve().then(work);
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), ANSWER_MS);
  });

  try {
    if ((await Promise.race([running, late])) === 'late') {
      running.catch(onLateFailure);
    }
  } finally {
    clearTimeout(timer);
  }
}
