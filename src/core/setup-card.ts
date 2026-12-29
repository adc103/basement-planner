/** Pure presentation choices for the in-room start card. */
export function setupCard(state: string, info: string, canScan: boolean, ready: boolean) {
  const settings = 'On Quest, open Settings > Physical space > Space Setup, then return here.';
  // `trace` turns the draw button into tracing the real walls: with no room there is nothing to draw against yet.
  const actions = { use: false, trace: false, scan: false, draw: ready, dismiss: 'Not now' };
  switch (state) {
    case 'found':
      return { ...actions, use: ready, heading: 'Does this match your room?',
        detail: info, body: 'Check the outlines against your walls. Use this room to add them to your plan.' };
    case 'importing':
      return { ...actions, draw: false, dismiss: '', heading: 'Adding your room', detail: info, body: 'Checking the walls before adding them.' };
    case 'import-failed':
      return { ...actions, heading: 'Your plan is unchanged', detail: 'Room import paused',
        body: info || 'Check the room scan, then try Setup > Import Quest room.' };
    case 'none':
    case 'failed':
      return { ...actions, trace: true, scan: canScan && ready,
        heading: state === 'none' ? 'No room saved yet' : 'Scan unavailable',
        detail: 'You do not need a scan.',
        body: 'Pinch each of your walls once and the app works out the room. ' +
          (canScan ? 'Or let Quest scan it for you.' : `Or let Quest do it: ${settings[0]!.toLowerCase()}${settings.slice(1)}`) };
    case 'scanning':
      return { ...actions, draw: false, heading: 'Scanning your room', detail: '',
        body: 'Look around every wall. Return here to review the outlines when Quest finishes.' };
    default:
      return { ...actions, heading: 'Looking for your room', detail: '',
        body: 'Checking Quest for saved walls. You can start drawing now if you prefer.' };
  }
}
