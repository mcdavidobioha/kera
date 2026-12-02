/**
 * @param {import('./request-list-model.js').Outcome} kind
 * @param {{ status: number | null, target: string | null }} context
 * @returns {{ headline: string, guidance: string, result: string, tone: 'fail' | 'warn' | 'ok' }}
 */
export function outcomeCopy(kind, { status, target }) {
  switch (kind) {
    case 'crashed':
      return {
        headline: 'Your app crashed on this request',
        guidance:
          'Read the error your app sent back, fix the handler, then replay this exact request to check the fix.',
        result: `Crashed · ${status}`,
        tone: 'fail',
      };
    case 'rejected':
      return {
        headline: 'Your app rejected this request',
        guidance: `Your app answered with ${status}. Check what it expected, then replay or edit and replay.`,
        result: `Rejected · ${status}`,
        tone: 'warn',
      };
    case 'no-response':
      return {
        headline: "Kera couldn't reach your app",
        guidance: `Is your app running on ${target ?? 'your target'}? Start it, then replay.`,
        result: 'No response',
        tone: 'fail',
      };
    default:
      return {
        headline: 'Your app handled this request',
        guidance: 'Nothing to fix. You can still replay it or compare it with another request.',
        result: `Worked · ${status}`,
        tone: 'ok',
      };
  }
}
