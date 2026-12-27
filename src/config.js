// Reads settings from environment variables once, and fails at startup
// if something is missing, instead of failing later inside a request.
export function loadConfig(env = process.env) {
  const required = (name) => {
    if (!env[name]) throw new Error(`Missing environment variable: ${name}`);
    return env[name];
  };
  const jwtSecret = required('JWT_SECRET');
  if (jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');

  return {
    port: Number(env.PORT ?? 3000),
    databaseUrl: required('DATABASE_URL'),
    jwtSecret,
    webhookSecret: required('WEBHOOK_SECRET'),
    redisUrl: required('REDIS_URL'),
    prefix: 'tomato', // start of every Redis key
    offerTtlSeconds: Number(env.OFFER_TTL_SECONDS ?? 30),
    dispatchRadiusKm: Number(env.DISPATCH_RADIUS_KM ?? 5),
    evalHooksEnabled: env.EVAL_HOOKS_ENABLED === 'true',
    demoAccounts: env.DEMO_ACCOUNTS === 'true',
    rateLimitPerMinute: Number(env.RATE_LIMIT_PER_MINUTE ?? 1200),
    groqApiKey: env.GROQ_API_KEY || null,
    groqModel: env.GROQ_MODEL || 'openai/gpt-oss-120b',
    geminiApiKey: env.GEMINI_API_KEY || null,
    geminiModel: env.GEMINI_MODEL || 'gemini-flash-lite-latest',
  };
}
