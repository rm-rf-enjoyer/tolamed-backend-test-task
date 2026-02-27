import { Op, Transaction, UniqueConstraintError } from 'sequelize';
import { sequelize } from '../db';
import { BonusTransaction } from '../models/BonusTransaction';

export async function getUserBalance(userId: string, transaction?: Transaction): Promise<number> {
  const accrualsSum = await BonusTransaction.sum('amount', {
    where: {
      user_id: userId,
      type: 'accrual',
      [Op.or]: [
        { expires_at: null },
        { expires_at: { [Op.gt]: new Date() } }
      ]
    },
    transaction
  });

  const spendsSum = await BonusTransaction.sum('amount', {
    where: {
      user_id: userId,
      type: 'spend'
    },
    transaction
  });

  return (accrualsSum || 0) - (spendsSum || 0);
}

export async function spendBonus(
  userId: string,
  amount: number,
  requestId: string
): Promise<{ duplicated: boolean }> {
  if (amount <= 0) throw new Error('INVALID_AMOUNT');
  if (!requestId) throw new Error('REQUEST_ID_REQUIRED');

  try {
    const result = await sequelize.transaction(async (t) => {
      // Проверяем существующее списание
      const existingSpend = await BonusTransaction.findOne({
        where: {
          user_id: userId,
          request_id: requestId,
          type: 'spend'
        },
        transaction: t
      });

      if (existingSpend) {
        if (existingSpend.amount === amount) {
          return { duplicated: true };
        } else {
          throw new Error('IDEMPOTENCY_CONFLICT');
        }
      }

      // Блокируем записи пользователя
      await BonusTransaction.findAll({
        where: { user_id: userId },
        limit: 1,
        lock: t.LOCK.UPDATE,
        transaction: t
      });

      // Проверяем баланс
      const balance = await getUserBalance(userId, t);
      if (balance < amount) {
        throw new Error('INSUFFICIENT_BALANCE');
      }

      // Создаём списание
      await BonusTransaction.create({
        user_id: userId,
        type: 'spend',
        amount,
        request_id: requestId,
        expires_at: null
      }, { transaction: t });

      return { duplicated: false };
    });

    return result;
  } catch (error) {
    if (error instanceof UniqueConstraintError ||
      (error instanceof Error && error.name === 'SequelizeUniqueConstraintError')) {
      throw new Error('CONCURRENT_REQUEST');
    }
    throw error;
  }
}