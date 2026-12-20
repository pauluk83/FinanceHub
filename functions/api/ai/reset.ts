import {
  authorizeWorkspace,
  checkOrigin,
  checkRateLimit,
  clientIp,
  jsonResponse,
  readJsonBody,
  resetAgent,
  runAi,
  type AiRequestContext,
} from '../../_lib/camelrun.ts';

/** POST /api/ai/reset — delete the workspace's camelRun agent and saved chat. */
export async function onRequestPost({ request, env }: AiRequestContext): Promise<Response> {
  return runAi(async () => {
    checkOrigin(request);
    const body = await readJsonBody(request);
    const access = await authorizeWorkspace(request, env, body.workspace);
    checkRateLimit(`${access.workspace}:reset`, 10);
    checkRateLimit(`ip:${clientIp(request)}:reset`, access.kind === 'local' ? 5 : 20);
    return jsonResponse(await resetAgent(env, access.workspace));
  });
}
