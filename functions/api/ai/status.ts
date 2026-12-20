import {
  checkOrigin,
  checkRateLimit,
  clientIp,
  getAgentStatus,
  jsonResponse,
  runAi,
  type AiRequestContext,
} from '../../_lib/camelrun.ts';

/** GET /api/ai/status — tells the app whether the hosted agent is switched on. */
export async function onRequestGet({ request, env }: AiRequestContext): Promise<Response> {
  return runAi(async () => {
    checkOrigin(request);
    const url = new URL(request.url);
    const live = url.searchParams.get('live') === '1';
    if (live) checkRateLimit(`ip:${clientIp(request)}:status`, 20);
    return jsonResponse(await getAgentStatus(env, live));
  });
}
