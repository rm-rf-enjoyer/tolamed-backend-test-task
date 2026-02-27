import { Queue, Worker } from 'bullmq';
import { Op, UniqueConstraintError } from 'sequelize';
import { sequelize } from './db';
import { BonusTransaction } from './models/BonusTransaction';

const isTest = process.env.NODE_ENV === 'test';

const connection = isTest
  ? { host: 'localhost', port: 6379 }
  : { host: process.env.REDIS_HOST || 'redis', port: Number(process.env.REDIS_PORT) || 6379 };

console.log(`[Queue] Connecting to Redis at ${connection.host}:${connection.port} (${isTest ? 'test' : 'development'})`);

export const bonusQueue = new Queue('bonusQueue', {
  connection,
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 1000
    },
    removeOnComplete: false,
    removeOnFail: false
  }
});

// Проверяем соединение с Redis через событие
bonusQueue.on('error', (err) => {
  console.error('[Queue] ❌ Redis connection error:', err);
});

let expireAccrualsWorker: Worker | null = null;

export function startExpireAccrualsWorker(): Worker {
  if (expireAccrualsWorker) {
    return expireAccrualsWorker;
  }

  console.log('[worker] 🔧 Creating new worker...');

  expireAccrualsWorker = new Worker(
    'bonusQueue',
    async (job) => {
      console.log(`[worker] 🔥 JOB RECEIVED: ${job.name}, id=${job.id}`);
      console.log(`[worker] Job data:`, job.data);

      if (job.name === 'expireAccruals') {
        console.log(`[worker] Processing expireAccruals job ${job.id}`);

        try {
          const expiredAccruals = await BonusTransaction.findAll({
            where: {
              type: 'accrual',
              expires_at: { [Op.lt]: new Date() }
            },
            attributes: ['id', 'user_id', 'amount']
          });

          console.log(`[worker] Found ${expiredAccruals.length} expired accruals`);

          for (const accrual of expiredAccruals) {
            const requestId = `expire:${accrual.id}`;
            console.log(`[worker] Processing accrual ${accrual.id}, amount=${accrual.amount}`);

            const existingSpend = await BonusTransaction.findOne({
              where: {
                user_id: accrual.user_id,
                request_id: requestId,
                type: 'spend'
              }
            });

            if (existingSpend) {
              console.log(`[worker] ⏭️ Spend already exists for accrual ${accrual.id}`);
              continue;
            }

            try {
              await sequelize.transaction(async (t) => {
                await BonusTransaction.findAll({
                  where: { user_id: accrual.user_id },
                  limit: 1,
                  lock: t.LOCK.UPDATE,
                  transaction: t
                });

                const spend = await BonusTransaction.create({
                  user_id: accrual.user_id,
                  type: 'spend',
                  amount: accrual.amount,
                  request_id: requestId,
                  expires_at: null
                }, { transaction: t });

                console.log(`[worker] ✅ Created spend for accrual ${accrual.id}:`, spend.toJSON());
              });
            } catch (err) {
              if (err instanceof UniqueConstraintError) {
                console.log(`[worker] ⏭️ Spend already exists (concurrent) for accrual ${accrual.id}`);
                continue;
              }
              throw err;
            }
          }

          console.log(`[worker] ✅ expireAccruals completed, jobId=${job.id}`);
        } catch (error) {
          console.error(`[worker] ❌ Error in expireAccruals job:`, error);
          throw error;
        }
      }
    },
    {
      connection,
      concurrency: 1,
    }
  );

  expireAccrualsWorker.on('failed', (job, err) => {
    console.error(`[worker] ❌ failed, jobId=${job?.id}`, err);
  });

  expireAccrualsWorker.on('completed', (job) => {
    console.log(`[worker] ✅ completed, jobId=${job?.id}`);
  });

  expireAccrualsWorker.on('error', (err) => {
    console.error(`[worker] 🔴 worker error:`, err);
  });

  expireAccrualsWorker.on('ready', () => {
    console.log('[worker] ✅ Worker ready and listening');
  });

  console.log('[worker] ✅ Worker created and started');
  return expireAccrualsWorker;
}

// Автоматически запускаем воркер при импорте
console.log('[queue] 📦 Initializing queue module...');
const worker = startExpireAccrualsWorker();
console.log('[queue] ✅ Worker initialized');

// Для тестов также запускаем воркер
if (isTest) {
  console.log('[queue] 🧪 Test mode: worker should be running');
}

// Проверяем статус очереди
setTimeout(async () => {
  try {
    const jobs = await bonusQueue.getJobs();
    console.log(`[queue] Current jobs in queue: ${jobs.length}`);
  } catch (err) {
    console.error('[queue] Failed to get jobs:', err);
  }
}, 1000);