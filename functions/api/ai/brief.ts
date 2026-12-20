import {
  AiError,
  authorizeWorkspace,
  briefWithAgent,
  checkOrigin,
  checkRateLimit,
  clientIp,
  jsonResponse,
  readJsonBody,
  runAi,
  type AiRequestContext,
} from '../../_lib/camelrun.ts';

/**
 * POST /api/ai/brief — one stateless pass that writes a short money brief
 * before the owner asks a question. It proposes no changes and saves no
 * conversation; the app already has a local brief and falls back to it.
 */
export async function onRequestPost({ request, env }: AiRequestContext): Promise<Response> {
  return runAi(async () => {
    checkOrigin(request);
    const body = await readJsonBody(request);
    const access = await authorizeWorkspace(request, env, body.workspace);
    const bucket = access.kind === 'local' ? 8 : 25;
    checkRateLimit(`${access.workspace}:brief`, 12);
    checkRateLimit(`ip:${clientIp(request)}:brief`, bucket);
    if (!body.snapshot || typeof body.snapshot !== 'object' || Array.isArray(body.snapshot)) {
      throw new AiError(400, 'The budget snapshot is missing.');
    }
    const localBrief = body.localBrief && typeof body.localBrief === 'object' && !Array.isArray(body.localBrief)
      ? body.localBrief
      : undefined;
    const result = await briefWithAgent(env, body.snapshot, localBrief);
    return jsonResponse({ text: result.text });
  });
}
