import { describe, expect, it } from 'vitest';
import { finishTotals } from '../src/core/flooring';

describe('finishTotals', () => {
  it('sums area per finish, adds 10% waste rounded up, and skips unfinished rooms', () => {
    const totals = finishTotals([
      { name: 'Bedroom', areaSqFt: 120, finish: 'carpet' },
      { name: 'Office', areaSqFt: 95.5, finish: 'carpet' },
      { name: 'Bath', areaSqFt: 40, finish: 'tile' },
      { name: 'Storage', areaSqFt: 60, finish: 'none' },
    ]);
    expect(totals).toEqual([
      { finish: 'carpet', areaSqFt: 215.5, buySqFt: 238 },
      { finish: 'tile', areaSqFt: 40, buySqFt: 44 },
    ]);
  });
});
