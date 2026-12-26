/// <reference lib="webworker" />
import { compileZodCode } from './zodCompile';

const ctx: DedicatedWorkerGlobalScope = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (ev: MessageEvent<string>) => {
  ctx.postMessage(compileZodCode(ev.data));
};
