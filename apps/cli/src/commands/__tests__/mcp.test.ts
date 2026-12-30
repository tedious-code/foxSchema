import { describe, expect, it } from 'vitest';
import { definitionsOnly, sharedNames } from '../mcp';

describe('mcp options', () => {
  it('reads names from both options, once each', () => {
    expect(sharedNames({ connection: ['dev'], connections: 'dev, my staging,,' })).toEqual(['dev', 'my staging']);
    expect(sharedNames({})).toEqual([]);
  });

  it('leaves a comma inside --connection alone', () => {
    expect(sharedNames({ connection: ['sales, EU'] })).toEqual(['sales, EU']);
  });

  it('shares rows only when the flag is absent or plainly false', () => {
    expect([undefined, false, 'false'].map(definitionsOnly)).toEqual([false, false, false]);
    expect([true, 'true', '', 'no', '${user_config.schema_only}'].map(definitionsOnly)).toEqual([true, true, true, true, true]);
  });
});
