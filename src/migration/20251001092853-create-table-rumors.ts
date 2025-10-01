'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
    async up(queryInterface: any, Sequelize: any) {
        await queryInterface.createTable('rumors', {
            id: {
                type: Sequelize.UUID,
                primaryKey: true,
                allowNull: false,
            },
            title: {
                type: Sequelize.TEXT,
                allowNull: false,
            },
            description: {
                type: Sequelize.TEXT,
                allowNull: true,
            },
            coin_ids: {
                type: Sequelize.JSON,
                allowNull: true,
            },
            confirmed: {
                type: Sequelize.BOOLEAN,
                allowNull: false,
                defaultValue: false,
            },
            status: {
                type: Sequelize.STRING(50),
                allowNull: false,
            },
            tags: {
                type: Sequelize.JSON,
                allowNull: true,
            },
            group: {
                type: Sequelize.STRING(100),
                allowNull: true,
            },
            creator: {
                type: Sequelize.STRING(100),
                allowNull: false,
            },
            hyperliquid_asset_symbols: {
                type: Sequelize.JSON,
                allowNull: true,
            },
            source_url: {
                type: Sequelize.TEXT,
                allowNull: true,
            },
            speculative_flag: {
                type: Sequelize.BOOLEAN,
                allowNull: false,
                defaultValue: false,
            },
            avatar_url: {
                type: Sequelize.TEXT,
                allowNull: true,
            },
            translations: {
                type: Sequelize.JSON,
                allowNull: true,
            },
            hyperliquid_asset_sentiment_stats: {
                type: Sequelize.JSON,
                allowNull: true,
            },
            pinned: {
                type: Sequelize.BOOLEAN,
                allowNull: false,
                defaultValue: false,
            },
            click_count: {
                type: Sequelize.INTEGER,
                allowNull: false,
                defaultValue: 0,
            },
            view_count: {
                type: Sequelize.INTEGER,
                allowNull: false,
                defaultValue: 0,
            },
            share_count: {
                type: Sequelize.INTEGER,
                allowNull: false,
                defaultValue: 0,
            },
            created_at: {
                type: Sequelize.DATE,
                allowNull: false,
            },
            updated_at: {
                type: Sequelize.DATE,
                allowNull: false,
            },
        });

        // Add indexes for better performance
        await queryInterface.addIndex('rumors', ['status']);
        await queryInterface.addIndex('rumors', ['confirmed']);
        await queryInterface.addIndex('rumors', ['speculative_flag']);
        await queryInterface.addIndex('rumors', ['pinned']);
        await queryInterface.addIndex('rumors', ['created_at']);
        await queryInterface.addIndex('rumors', ['updated_at']);
        await queryInterface.addIndex('rumors', ['creator']);
    },

    async down(queryInterface: any, Sequelize: any) {
        await queryInterface.dropTable('rumors');
    }
};
