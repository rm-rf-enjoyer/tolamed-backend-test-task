import { Sequelize } from 'sequelize';
import { BonusTransaction, initBonusTransactionModel } from './models/BonusTransaction';
import { User, initUserModel } from './models/User';

const isTest = process.env.NODE_ENV === 'test';

const DB_HOST = process.env.DB_HOST || (isTest ? 'localhost' : 'postgres');
const DB_PORT = isTest ? 5433 : Number(process.env.DB_PORT || 5432);
const DB_NAME = process.env.DB_NAME || 'appdb';
const DB_USER = process.env.DB_USER || 'app';
const DB_PASSWORD = process.env.DB_PASSWORD || 'app';

console.log(`[DB] Connecting to ${DB_HOST}:${DB_PORT} (${isTest ? 'test' : 'development'})`);

export const sequelize = new Sequelize(DB_NAME, DB_USER, DB_PASSWORD, {
  host: DB_HOST,
  port: DB_PORT,
  dialect: 'postgres',
  logging: console.log, // ВКЛЮЧАЕМ ЛОГИ SQL
});

// Проверяем подключение
sequelize.authenticate()
  .then(() => console.log('✅ Database connection OK'))
  .catch(err => console.error('❌ Database connection error:', err));

initUserModel(sequelize);
initBonusTransactionModel(sequelize);

User.hasMany(BonusTransaction, {
  foreignKey: 'user_id',
  as: 'bonusTransactions',
});

BonusTransaction.belongsTo(User, {
  foreignKey: 'user_id',
  as: 'user',
});