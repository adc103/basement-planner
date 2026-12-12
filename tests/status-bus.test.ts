import { expect,it } from 'vitest';
import { resolveStatus, StatusBus } from '../src/app/status-bus';
it('resolves error, modal, drag, confirmation, proposal and resting hints in order',()=>{
  const c={errorToast:'Error',modalMode:'Camera',activeDragText:'Moving',transientToast:'Done',reviewSummary:'Proposal',reviewFeedback:'',selectionSummary:'Selected wall',toolHint:'Select'};
  for(const key of ['errorToast','modalMode','activeDragText','transientToast','reviewSummary','selectionSummary','toolHint'] as const){
    expect(resolveStatus(c)).toBe(c[key]);c[key]='';
  }
  expect(resolveStatus(c)).toBe('');
});
it('expires confirmations and errors at 3500 and 4000 ms without reviving stale text',()=>{
  const b=new StatusBus();b.context.toolHint='Select';
  b.observe('Moved',0);expect(b.resolve(3499)).toBe('Moved');
  b.observe('Moved',3500);expect(b.resolve(3500)).toBe('Select');
  b.context.reviewSummary='Proposal';b.confirm('Undid',4000);b.error('Blocked',4000);
  expect(b.resolve(7999)).toBe('Blocked');expect(b.resolve(8000)).toBe('Proposal');
  b.context.modalMode='Camera';expect(b.resolve(9000)).toBe('Camera');
  b.reset();expect(b.resolve(9001)).toBe('Proposal');
});

it('emits only the highest-priority toast and drops it on expiry/context change',()=>{
  const bus=new StatusBus();
  bus.context.toolHint='Select';bus.confirm('Done',0);
  expect(bus.toast(100)).toBe('Done');
  bus.context.modalMode='Camera';expect(bus.toast(200)).toBe('');
  bus.error('Blocked',300);expect(bus.toast(400)).toBe('Blocked');
  expect(bus.toast(4300)).toBe('');
  bus.context.modalMode='';
  bus.confirm('Moved',5000);bus.observe('Review opened',5100,true);
  expect(bus.toast(5200)).toBe('');
});

it('hands feedback from raised wrist status to a bounded floating hint without reviving expired confirmations', () => {
  const bus = new StatusBus();
  bus.context.toolHint = 'Pinch two points';
  bus.confirm('Done', 0);
  expect(bus.resolve(100)).toBe('Done');
  expect(bus.wristToast(100, true, false, true)).toBe('');
  expect(bus.wristToast(200, false, false, true)).toBe('Done');
  expect(bus.wristToast(3600, false, false, true)).toBe('Pinch two points');
  expect(bus.wristToast(3601, false, false, false)).toBe('');
  expect(bus.wristToast(3601, false, true, false)).toBe('Thinking...');
  bus.error('Blocked', 3700);
  expect(bus.wristToast(3800, false, true, true)).toBe('Blocked');
  expect(bus.wristToast(3800, true, true, true)).toBe('');
});
