export function isServerlessEnvironment(env: NodeJS.ProcessEnv): boolean {
  return Boolean(
    env.VERCEL === '1' ||
    env.AWS_LAMBDA_FUNCTION_NAME ||
    env.AWS_EXECUTION_ENV?.startsWith('AWS_Lambda_') ||
    env.NETLIFY === 'true' ||
    env.CF_PAGES === '1' ||
    env.FUNCTIONS_WORKER_RUNTIME ||
    env.K_SERVICE,
  );
}
