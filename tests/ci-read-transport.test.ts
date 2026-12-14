import { expect,it } from 'vitest';
// @ts-expect-error Test-only native Node module.
import { readTool,validRead } from '../scripts/ci-read-transport.mjs';
it('allows only public, read-only MCP commands and refuses mutations and special CLI flags',()=>{
  expect(readTool(['ecs','query'])).toBe('ecs_query_entity');
  expect(readTool(['xr','list-targets'])).toBe('xr_list_targets');
  for(const args of [['ecs','set-component'],['xr','select'],['xr','set-transform'],['browser','run','script.mjs'],['ui','inspect','--timeout','10']])expect(readTool(args)).toBeUndefined();
});
it('validates response shapes before returning fast reads',()=>{
  expect(validRead('ecs_query_entity',{components:[]})).toBe(true);
  expect(validRead('ecs_find_entities',{entities:[],total:0})).toBe(true);
  expect(validRead('ui_inspect',{panel:{},elements:[]})).toBe(true);
  expect(validRead('xr_list_targets',{targets:[]})).toBe(true);
  expect(validRead('ecs_query_entity',{error:'bad'})).toBe(false);
  expect(validRead('xr_select',{result:true})).toBe(false);
});
