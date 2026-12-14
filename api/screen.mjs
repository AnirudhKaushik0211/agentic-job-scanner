// Vercel function for web mode (b). The only file that reads process.env.GEMINI_API_KEY.
// Web-standard handler: receives a Request, returns a Response. Deployment is an owner action.
import { buildHandler } from '../web/wire.mjs';
const handle = buildHandler({
  ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS,
  GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  GEMINI_MODEL: process.env.GEMINI_MODEL,
  RL_SALT: process.env.RL_SALT,
  UPSTASH_REDIS_REST_URL: process.env.UPSTASH_REDIS_REST_URL,
  UPSTASH_REDIS_REST_TOKEN: process.env.UPSTASH_REDIS_REST_TOKEN,
  IP_DAILY_LIMIT: process.env.IP_DAILY_LIMIT,
  GLOBAL_DAILY_CAP: process.env.GLOBAL_DAILY_CAP,
}, { log: (fields) => process.stdout.write(JSON.stringify(fields) + '\n') });
export default {
  async fetch(request) {
    const headers = {};
    request.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
    const res = await handle({ method: request.method, headers, body: request.body });
    return new Response(res.body, { status: res.status, headers: res.headers });
  },
};
