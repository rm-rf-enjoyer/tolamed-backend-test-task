import { NextFunction, Request, Response } from 'express';
import { UniqueConstraintError } from 'sequelize';
import { bonusQueue } from '../queue';
import { spendBonus } from '../services/bonus.service';

type AppError = Error & { status?: number };

function createAppError(message: string, status: number): AppError {
  const error = new Error(message) as AppError;
  error.status = status;
  return error;
}

// Эндпоинт для списания бонусов
export async function spendUserBonus(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const amount = Number(req.body?.amount);
    const userId = req.params.id;
    const requestId = (req.headers['idempotency-key'] as string) || req.body.requestId;

    if (!requestId) {
      throw createAppError('Idempotency-Key or requestId is required', 400);
    }

    if (!Number.isInteger(amount) || amount <= 0) {
      throw createAppError('amount must be a positive integer', 400);
    }

    const result = await spendBonus(userId, amount, requestId);

    res.json({
      success: true,
      duplicated: result.duplicated
    });

  } catch (error) {
    // Добавляем статусы для разных ошибок
    if (error instanceof Error) {
      if (error.message === 'INSUFFICIENT_BALANCE') {
        next(createAppError('Insufficient balance', 400));
        return;
      }
      if (error.message === 'IDEMPOTENCY_CONFLICT') {
        next(createAppError('Idempotency conflict: requestId already used with different amount', 409));
        return;
      }
    }
    if (error instanceof UniqueConstraintError) {
      next(createAppError('Concurrent request detected', 409));
      return;
    }
    next(error);
  }
}

// Эндпоинт для постановки задачи в очередь
export async function enqueueExpireAccrualsJob(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    await bonusQueue.add('expireAccruals',
      {
        createdAt: new Date().toISOString(),
        triggeredBy: 'api'
      },
      {
        jobId: 'expire-accruals',
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 1000
        }
      }
    );

    res.json({
      queued: true,
      message: 'Expire accruals job has been queued'
    });
  } catch (error) {
    next(error);
  }
}