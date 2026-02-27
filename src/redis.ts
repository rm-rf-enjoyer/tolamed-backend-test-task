import IORedis from 'ioredis';

// Определяем окружение
const isTest = process.env.NODE_ENV === 'test';

// Для тестов используем localhost, для Docker - redis
const REDIS_HOST = isTest ? 'localhost' : (process.env.REDIS_HOST || 'redis');
const REDIS_PORT = Number(process.env.REDIS_PORT || 6379);

console.log(`[Redis] Connecting to ${REDIS_HOST}:${REDIS_PORT} (${isTest ? 'test' : 'development'})`);

export const redis = new IORedis({
  host: REDIS_HOST,
  port: REDIS_PORT,
  maxRetriesPerRequest: null,
  retryStrategy: (times) => {
    if (isTest) {
      // В тестах не ретраим, быстро падаем
      return null;
    }
    return Math.min(times * 50, 2000);
  }
});

// Обработка ошибок для тестов
if (isTest) {
  redis.on('error', (err) => {
    console.error('[Redis] Connection error:', err.message);
  });
}
