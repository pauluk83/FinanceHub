import {
  AGENT_NAME,
  AiError,
  authorizeWorkspace,
  chatWithAgent,
  checkOrigin,
  checkRateLimit,
  clientIp,
  jsonResponse,
  readJsonBody,
  requiredText,
  runAi,
  type AiRequestContext,
} from '../../_lib/camelrun.ts';

/** POST /api/ai/chat — send one budget question to the workspace's camelRun agent. */
export async function onRequestPost({ request, env }: AiRequestContext): Promise<Response> {
  return runAi(async () => {
    checkOrigin(request);
    const body = await readJsonBody(request);
    const access = await authorizeWorkspace(request, env, body.workspace);
    checkRateLimit(`${access.workspace}:chat`, 30);
    checkRateLimit(`ip:${clientIp(request)}:chat`, access.kind === 'local' ? 12 : 60);
    const question = requiredText(body.question, 4000, 'The question');
    if (!body.snapshot || typeof body.snapshot !== 'object' || Array.isArray(body.snapshot)) {
      throw new AiError(400, 'The budget snapshot is missing.');
    }
    const result = await chatWithAgent(env, access.workspace, question, body.snapshot);
    return jsonResponse({ text: result.text, agent: AGENT_NAME });
  });
}
