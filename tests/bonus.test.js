const request = require('supertest');
const app = require('../src/app').default;
const { BonusTransaction } = require('../src/models/BonusTransaction');
const { User } = require('../src/models/User');
const { sequelize } = require('../src/db');
const { startExpireAccrualsWorker } = require('../src/queue');

let worker;

beforeAll(async () => {
    try {
        await sequelize.authenticate();
        console.log('✅ Database connection OK');
        await sequelize.sync({ force: true });
        console.log('✅ Database synced');
        console.log('✅ Worker started');
    } catch (error) {
        console.error('❌ Database error:', error);
        throw error;
    }
});

beforeEach(async () => {
    try {
        await BonusTransaction.destroy({ where: {} });
        await User.destroy({ where: {} });
        console.log('✅ Data cleared');
    } catch (error) {
        console.error('❌ Clear error:', error);
    }
});

afterAll(async () => {
    if (worker) {
        await worker.close();
    }
    await sequelize.close();
});

describe('Bonus System - POST /users/:id/spend', () => {
    const userId = '123e4567-e89b-12d3-a456-426614174000';
    const userName = 'Test User';

    beforeEach(async () => {
        await User.create({
            id: userId,
            name: userName
        });
        console.log('✅ Test user created');
    });

    test('1. Повторный запрос с тем же requestId не создает второе списание', async () => {
        console.log('\n=== TEST 1 START ===');

        try {
            const accrual = await BonusTransaction.create({
                user_id: userId,
                type: 'accrual',
                amount: 100,
                expires_at: null,
                request_id: null
            });
            console.log('✅ Accrual created:', accrual.toJSON());

            const requestId = 'test-duplicate';

            const res1 = await request(app)
                .post(`/users/${userId}/spend`)
                .send({ amount: 30, requestId });

            console.log('Response 1:', res1.status, res1.body);
            expect(res1.status).toBe(200);
            expect(res1.body).toEqual({ success: true, duplicated: false });

            const res2 = await request(app)
                .post(`/users/${userId}/spend`)
                .send({ amount: 30, requestId });

            console.log('Response 2:', res2.status, res2.body);
            expect(res2.status).toBe(200);
            expect(res2.body).toEqual({ success: true, duplicated: true });

            const spends = await BonusTransaction.findAll({
                where: { user_id: userId, type: 'spend' }
            });
            console.log('Spends found:', spends.length);
            expect(spends).toHaveLength(1);

            console.log('✅ TEST 1 PASSED');
        } catch (error) {
            console.error('❌ TEST 1 ERROR:', error);
            throw error;
        }
    });

    test('2. Начисление с истекшим сроком не учитывается в балансе', async () => {
        console.log('\n=== TEST 2 START ===');

        try {
            const expired = await BonusTransaction.create({
                user_id: userId,
                type: 'accrual',
                amount: 50,
                expires_at: new Date(Date.now() - 24 * 60 * 60 * 1000),
                request_id: null
            });
            console.log('✅ Expired accrual created:', expired.toJSON());

            const active = await BonusTransaction.create({
                user_id: userId,
                type: 'accrual',
                amount: 30,
                expires_at: null,
                request_id: null
            });
            console.log('✅ Active accrual created:', active.toJSON());

            const res = await request(app)
                .post(`/users/${userId}/spend`)
                .send({ amount: 40, requestId: 'test-2' });

            console.log('Response:', res.status, res.body);
            expect(res.status).toBe(400);
            expect(res.body.message).toBe('Insufficient balance');

            console.log('✅ TEST 2 PASSED');
        } catch (error) {
            console.error('❌ TEST 2 ERROR:', error);
            throw error;
        }
    });

    test('3. Конкурентные списания не уходят в минус', async () => {
        console.log('\n=== TEST 3 START ===');

        try {
            const accrual = await BonusTransaction.create({
                user_id: userId,
                type: 'accrual',
                amount: 100,
                expires_at: null,
                request_id: null
            });
            console.log('✅ Accrual created:', accrual.toJSON());

            const requests = Array(5).fill(null).map((_, i) =>
                request(app)
                    .post(`/users/${userId}/spend`)
                    .send({ amount: 30, requestId: `concurrent-${i}` })
            );

            console.log('Sending 5 concurrent requests...');
            const responses = await Promise.all(requests);

            responses.forEach((r, i) => {
                console.log(`Response ${i}:`, r.status, r.body);
            });

            const successful = responses.filter(r => r.status === 200 && r.body.success);
            console.log('Successful requests:', successful.length);
            expect(successful).toHaveLength(3);

            const totalSpent = await BonusTransaction.sum('amount', {
                where: { user_id: userId, type: 'spend' }
            });
            console.log('Total spent:', totalSpent);
            expect(totalSpent).toBe(90);

            console.log('✅ TEST 3 PASSED');
        } catch (error) {
            console.error('❌ TEST 3 ERROR:', error);
            throw error;
        }
    });
});

describe('Bonus System - POST /jobs/expire-accruals', () => {
    const userId = '123e4567-e89b-12d3-a456-426614174000';
    const userName = 'Test User';

    beforeEach(async () => {
        await User.create({
            id: userId,
            name: userName
        });
    });

    test('4. Повторная обработка не создает дубли списаний', async () => {
        console.log('\n=== TEST 4 START ===');

        try {
            // Создаем просроченное начисление
            const accrual = await BonusTransaction.create({
                user_id: userId,
                type: 'accrual',
                amount: 70,
                expires_at: new Date(Date.now() - 1000),
                request_id: null
            });
            console.log('✅ Expired accrual created:', accrual.toJSON());

            // Первая постановка задачи
            console.log('First job enqueue...');
            const res1 = await request(app).post('/jobs/expire-accruals');
            console.log('Response 1:', res1.status, res1.body);
            expect(res1.status).toBe(200);

            // Ждем выполнения воркера (увеличиваем до 10 секунд)
            console.log('Waiting for worker to process...');
            await new Promise(resolve => setTimeout(resolve, 10000));

            // Проверяем списание несколько раз с интервалом
            let spend1 = null;
            for (let i = 0; i < 5; i++) {
                spend1 = await BonusTransaction.findOne({
                    where: {
                        user_id: userId,
                        type: 'spend',
                        request_id: `expire:${accrual.id}`
                    }
                });
                if (spend1) break;
                console.log(`Attempt ${i + 1}: spend not found, waiting...`);
                await new Promise(resolve => setTimeout(resolve, 1000));
            }

            console.log('Spend after first job:', spend1 ? spend1.toJSON() : null);
            expect(spend1).not.toBeNull();
            expect(spend1.amount).toBe(70);

            // Вторая постановка задачи
            console.log('Second job enqueue...');
            const res2 = await request(app).post('/jobs/expire-accruals');
            console.log('Response 2:', res2.status, res2.body);
            expect(res2.status).toBe(200);

            await new Promise(resolve => setTimeout(resolve, 5000));

            // Проверяем что дубль не создался
            const spends = await BonusTransaction.findAll({
                where: {
                    user_id: userId,
                    type: 'spend',
                    request_id: `expire:${accrual.id}`
                }
            });
            console.log('Spends after second job:', spends.length);
            expect(spends).toHaveLength(1);

            console.log('✅ TEST 4 PASSED');
        } catch (error) {
            console.error('❌ TEST 4 ERROR:', error);
            throw error;
        }
    }, 30000);
}); 