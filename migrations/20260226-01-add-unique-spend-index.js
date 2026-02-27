'use strict';

module.exports = {
    up: async (queryInterface, Sequelize) => {
        // Добавляем уникальный индекс на (user_id, request_id) для записей типа 'spend'
        await queryInterface.addIndex('bonus_transactions', ['user_id', 'request_id'], {
            unique: true,
            name: 'bonus_transactions_spend_user_request_unique',
            where: {
                type: 'spend',
                request_id: { [Sequelize.Op.ne]: null }
            }
        });
    },

    down: async (queryInterface) => {
        await queryInterface.removeIndex('bonus_transactions', 'bonus_transactions_spend_user_request_unique');
    }
};