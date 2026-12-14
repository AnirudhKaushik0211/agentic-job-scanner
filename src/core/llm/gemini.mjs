// Gemini REST provider. The only core module that performs network I/O (through an injected fetch).
// The key travels in the x-goog-api-key header, never in the URL, and never appears in errors.
import { buildPrompt } from '../prompts.mjs';
import { LlmError } from './provider.mjs';

export const DEFAULT_MODEL = 'gemini-3.5-flash-lite'; // owner-supplied, unverified (design D8)
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
const BACKOFF_MS = [1000, 3000];

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createGeminiProvider({ apiKey, model = DEFAULT_MODEL, fetchImpl = globalThis.fetch, sleep = defaultSleep, timeoutMs = 20000, maxOutputTokens = 1024 } = {}) {
  if (!apiKey) throw new LlmError('AUTH', 'no API key supplied', { fatal: true });
  if (typeof fetchImpl !== 'function') throw new LlmError('PROVIDER', 'no fetch implementation available', { fatal: true });

  async function attemptOnce(body, signal) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    const onAbort = () => ctl.abort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    try {
      return await fetchImpl(`${ENDPOINT}/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(body),
        signal: ctl.signal,
      });
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  return {
    name: 'gemini',
    model,
    async generate({ task, input, signal }) {
      const { system, user } = buildPrompt(task, input);
      const body = {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0, maxOutputTokens },
      };
      let lastCode = 'NETWORK';
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) await sleep(BACKOFF_MS[attempt - 1]);
        let res;
        try {
          res = await attemptOnce(body, signal);
        } catch (e) {
          lastCode = e && e.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK';
          continue;
        }
        if (res.status === 401 || res.status === 403) throw new LlmError('AUTH', 'provider rejected the API key (check GEMINI_API_KEY)', { fatal: true });
        if (res.status === 404) throw new LlmError('MODEL_NOT_FOUND', 'model not found: check provider.model', { fatal: true });
        if (res.status === 429) {
          lastCode = 'RATE_LIMIT';
          continue;
        }
        if (res.status >= 500) {
          lastCode = 'NETWORK';
          continue;
        }
        if (res.status !== 200) throw new LlmError('PROVIDER', `provider returned HTTP ${res.status}`);
        let data;
        try {
          data = await res.json();
        } catch {
          throw new LlmError('BAD_JSON', 'provider reply was not JSON');
        }
        const text = data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts && data.candidates[0].content.parts[0] && data.candidates[0].content.parts[0].text;
        let json;
        try {
          json = JSON.parse(text);
        } catch {
          throw new LlmError('BAD_JSON', 'model reply was not valid JSON');
        }
        const u = (data && data.usageMetadata) || {};
        return { json, usage: { in: u.promptTokenCount || 0, out: u.candidatesTokenCount || 0 } };
      }
      throw new LlmError(lastCode, lastCode === 'RATE_LIMIT' ? 'provider rate limit or quota reached' : `provider unreachable (${lastCode.toLowerCase()})`);
    },
  };
}
