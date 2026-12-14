// Tool registry. Every tool declares its effects; the registry rejects anything outside the allowed set
// (invariant I2). No tool sends, applies, posts or pushes.
export const EFFECTS = Object.freeze(['none', 'network-read', 'model-call', 'local-read', 'write-local']);

const tools = new Map();

export function defineTool(manifest) {
  const { name, effects, inputSchema, run } = manifest;
  if (!name || typeof run !== 'function') throw new Error('tool needs a name and run()');
  if (!Array.isArray(effects) || !effects.length || effects.some((e) => !EFFECTS.includes(e))) {
    throw new Error(`tool ${name}: effects must be a non-empty subset of ${EFFECTS.join(', ')}`);
  }
  if (tools.has(name)) throw new Error(`tool ${name} is already defined`);
  const t = Object.freeze({ name, effects: Object.freeze([...effects]), inputSchema: inputSchema || {}, run });
  tools.set(name, t);
  return t;
}

export const getTool = (name) => tools.get(name);
export const listTools = () => [...tools.values()];
