import * as V from './voices.js';

// A worker that makes the sounds in voices.js, away from the thread that draws. Each message is
// a list of [name, ...arguments]; the reply for each entry is the finished samples.
self.onmessage = ({ data: { id, calls } }) => {
  const out = calls.map(([name, ...args]) => V[name](...args));
  self.postMessage({ id, out }, out.map((a) => a.buffer));
};
