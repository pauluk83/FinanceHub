import {
  authorizeWorkspace,
  checkOrigin,
  checkRateLimit,
  clientIp,
  guessWithAgent,
  jsonResponse,
  readJsonBody,
  requiredText,
  runAi,
  type AiRequestContext,
} from '../../_lib/camelrun.ts';

/** POST /api/ai/guess — one stateless pass that labels merchants in the import grid. */
export async function onRequestPost({ request, env }: AiRequestContext): Promise<Response> {
  return runAi(async () => {
    checkOrigin(request);
    const body = await readJsonBody(request);
    const access = await authorizeWorkspace(request, env, body.workspace);
    checkRateLimit(`${access.workspace}:guess`, 15);
    checkRateLimit(`ip:${clientIp(request)}:guess`, access.kind === 'local' ? 8 : 40);
    const system = requiredText(body.system, 8000, 'The instructions');
    const user = requiredText(body.user, 200_000, 'The merchant list');
    const result = await guessWithAgent(env, { system, user });
    return jsonResponse({ text: result.text });
  });
}
