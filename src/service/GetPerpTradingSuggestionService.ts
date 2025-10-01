import OpenAIHelper from '../../lib/helper/OpenAIHelper';
import ResponseHelper from '../../lib/helper/ResponseHelper';
import Logger from '../../lib/Logger';
import serviceBase from '../Base';
import Postgres from '../../lib/Postgres';
import PerpTradingSuggestionsCache from '../../lib/cache/PerpTradingSuggestionsCache';
import Constants from './Constants';
import ServiceLocksByLockKey from '../../lib/cache/ServiceLocksByLockKey';
import PerpTradingPromptV1 from '../../lib/constant/prompt/trading/v1';
import PerpTradeData from '../../models/PerpTradeData';
import { PerpTradeDataModelAttributes } from '../../lib/Types';
import { TradingHelper } from '../../lib/helper/TradingHelper';
import { v4 as uuidv4 } from 'uuid';
import GetTradingSuggestionsById from './GetTradingSuggestionsById';
import OpenAIQuotaCooldownCache from '../../lib/cache/OpenAIQuotaCooldownCache';

export default class GetPerpTradingSuggestionService extends serviceBase {

    private result: any;

    private suggestionId: string;

    constructor(params: any) {
        super(params);
        const oThis = this;
        oThis.result = [];
        oThis.suggestionId = params.suggestionId || null;
    }

    public async servicePerform(): Promise<any> {
        const oThis = this;

        Logger.info('GetPerpTradingSuggestionService::servicePerform::No suggestion ID provided, getting perp trade suggestions');
        await oThis.getPerpTradeSuggestions();
        return oThis.prepareResponse();
    }

    private async getPerpTradeSuggestions(): Promise<void> {
        try {
            const oThis = this;
            const suggestionsCache = new PerpTradingSuggestionsCache();
            const cachedSuggestions = await suggestionsCache.get();
            if (cachedSuggestions != null) {
                Logger.info('GetPerpTradingSuggestionService::getPerpTrades::Cache hit');
                oThis.result = cachedSuggestions;
                return;
            }

            const lockKey = Constants.PERP_TRADING_SUGGESTIONS_LOCK_KEY;
            Logger.info(`GetPerpTradingSuggestionService::getPerpTrades::Cache miss, checking OpenAI quota cooldown and lock: ${lockKey}`);

            // Cooldown guard: if last attempt failed due to quota, do not make a new call for 10 minutes
            const quotaCooldown = new OpenAIQuotaCooldownCache({ lockKey });
            const cooldown = await quotaCooldown.get();
            const nowMs = Date.now();

            if (cooldown && nowMs < cooldown.expiresAt) {
                const retryAfterSeconds = Math.max(0, Math.ceil((cooldown.expiresAt - nowMs) / 1000));
                Logger.info(`GetPerpTradingSuggestionService::getPerpTrades::OpenAI quota cooldown active; retryAfterSeconds=${retryAfterSeconds}`);
                const errResp = ResponseHelper.error(['somethingWentWrong'], { retryAfterSeconds });
                return Promise.reject({ ...errResp, statusCode: 402 });
            }

            const lockCache = new ServiceLocksByLockKey({ lockKey });
            const lockResp = await lockCache.fetch();
            const lockData = lockResp?.data?.[lockKey];

            if (lockData && lockData.acquired === true) {
                Logger.info('GetPerpTradingSuggestionService::getPerpTrades::Lock found, generation in progress');
                oThis.result = { generatingSuggestions: true };
                return;
            }

            // Acquire DB lock and start generation
            await oThis.acquireDbLock(lockKey);

            await oThis.kickoffGeneration(lockKey, suggestionsCache);
            return;
        } catch (error: any) {
            Logger.error(`GetPerpTradingSuggestionService::getPerpTrades::Error: ${error?.message || JSON.stringify(error)}`);
            throw error;
        }
    }

    private async kickoffGeneration(lockKey: string, suggestionsCache: PerpTradingSuggestionsCache): Promise<void> {
        const oThis = this;
        try {
            if (Constants.useSampleOpenAIResponse) {
                const sampleOpenAIResponse = Constants.SAMPLE_OPEN_AI_RESPONSE;
                const suggestionId = uuidv4();
                const now = new Date();
                const cacheFormatted = TradingHelper.formatPerpTradingSuggestions(sampleOpenAIResponse, suggestionId, now);
                const db = await Postgres.getDbModels();
                await suggestionsCache.set(cacheFormatted);
                await db.perpTradingLogs.bulkCreate(TradingHelper.buildPerpTradingLogRecords(sampleOpenAIResponse, suggestionId, now));
                await oThis.updateLockAndClearCache(lockKey, {
                    acquired: false,
                    responseStatus: Constants.OPENAI_RESPONSE_STATUS.SUCCEEDED
                });

                oThis.result = { generatingSuggestions: true };
                return;
            }

            const openAIHelper = new OpenAIHelper();
            const schema = PerpTradingPromptV1.getSuggestionsSchema();
            const market = await oThis.getTopTrendingPerpTokensFromDb();

            const rumorsRaw = await oThis.fetchRumourData();
            const formattedRumors = oThis.formatRumourData(rumorsRaw || []);
            Logger.info(`GetPerpTradingSuggestionService::kickoffGeneration::Fetched ${formattedRumors?.length || 0} rumors`);
            const rumourData = formattedRumors.length > 0 ? JSON.stringify(formattedRumors) : undefined;

            const prompt = PerpTradingPromptV1.getSuggestionPrompt(JSON.stringify(market), rumourData) || '';

            const requestStartTime = new Date();
            const resp = await openAIHelper.generatePerpTradingContent(prompt, schema, { background: true });
            const responseId = resp?.id || null;

            if (responseId) {
                await oThis.updateDbLock(lockKey, {
                    responseId,
                    responseStatus: Constants.OPENAI_RESPONSE_STATUS.IN_PROGRESS
                });
                try {
                    const db = await Postgres.getDbModels();
                    await db.openAIRequestLogs.create({
                        responseId: responseId,
                        startTime: requestStartTime,
                        responseStatus: Constants.OPENAI_RESPONSE_STATUS.IN_PROGRESS
                    });
                } catch (error: any) {
                    Logger.error(`GetPerpTradingSuggestionService::kickoffGeneration::Failed to create OpenAIRequestLog: ${error?.message}`);
                }
            } else {
                await oThis.updateLockAndClearCache(lockKey, {
                    acquired: false,
                    responseStatus: Constants.OPENAI_RESPONSE_STATUS.FAILED
                });
            }
            oThis.result = { generatingSuggestions: true };
            return;
        } catch (error: any) {
            Logger.error(`GetPerpTradingSuggestionService::getPerpTrades::Failed to start OpenAI background job: ${error?.message}`);
            await oThis.updateLockAndClearCache(lockKey, {
                acquired: false,
                responseStatus: Constants.OPENAI_RESPONSE_STATUS.FAILED
            });
            oThis.result = { generatingSuggestions: true };
            return;
        }
    }

    private async updateDbLock(lockKey: string, fields: Record<string, any>): Promise<void> {
        const db = await Postgres.getDbModels();
        await db.serviceLocks.update({ ...fields }, { lockKey });
        return;
    }

    private async clearLockCache(lockKey: string): Promise<void> {
        const lockCache = new ServiceLocksByLockKey({ lockKey });
        await lockCache.clear();
    }

    private async updateLockAndClearCache(lockKey: string, fields: Record<string, any>): Promise<void> {
        await this.updateDbLock(lockKey, fields);
        await this.clearLockCache(lockKey);
    }

    private async acquireDbLock(lockKey: string): Promise<void> {
        const oThis = this;
        const db = await Postgres.getDbModels();
        const now = new Date();
        const existing = await db.serviceLocks.findOne({ lockKey });
        if (!existing) {
            await db.serviceLocks.create({
                lockKey,
                acquired: true,
                acquiredAt: now,
                responseId: null,
                responseStatus: Constants.OPENAI_RESPONSE_STATUS.IN_PROGRESS,
                createdAt: now,
                updatedAt: now
            });
        } else {
            await db.serviceLocks.update({
                acquired: true,
                acquiredAt: now,
                responseId: null,
                responseStatus: Constants.OPENAI_RESPONSE_STATUS.IN_PROGRESS,
                updatedAt: now
            }, { lockKey });
        }
        await oThis.clearLockCache(lockKey);
    }

    private num(v: any): number | null {
        return v != null ? Number(v) : null;
    }

    private mapDbRowToAnalysisInput(t: PerpTradeDataModelAttributes) {
        const oThis = this;
        return {
            symbol: t.symbol,
            base: t.base,
            quote: t.quote,
            mark_price: oThis.num(t.mark_price),
            mid_price: oThis.num(t.mid_price),
            max_leverage: oThis.num(t.max_leverage),
            open_interest_usd: oThis.num(t.open_interest_usd),
            funding_rate: oThis.num(t.funding_rate),
            next_funding_rate: oThis.num(t.next_funding_rate),
            funding_rate_trajectory: t.funding_rate_trajectory || null,
            bid_ask_spread: oThis.num(t.bid_ask_spread),
            bid_ask_spread_percentage_mark: oThis.num(t.bid_ask_spread_percentage_mark),
            'bid_liquidity_0.25pct': oThis.num(t.bid_liquidity_0_25pct),
            'ask_liquidity_0.25pct': oThis.num(t.ask_liquidity_0_25pct),
            'total_liquidity_0.25pct': oThis.num(t.total_liquidity_0_25pct),
            order_book_imbalance_pct: oThis.num(t.order_book_imbalance_pct),
            price_change_24h: oThis.num(t.price_change_24h),
            price_change_percent_24h: oThis.num(t.price_change_percent_24h),
            rsi_15m_14: oThis.num(t.rsi_15m_14),
            rsi_1h_14: oThis.num(t.rsi_1h_14),
            rsi_4h_14: oThis.num(t.rsi_4h_14),
            atr_15m_14: oThis.num(t.atr_15m_14),
            atr_1h_14: oThis.num(t.atr_1h_14),
            atr_4h_14: oThis.num(t.atr_4h_14),
            atr_15m_14_pct: oThis.num(t.atr_15m_14_pct),
            atr_1h_14_pct: oThis.num(t.atr_1h_14_pct),
            atr_4h_14_pct: oThis.num(t.atr_4h_14_pct),
            swing_high_4h_6: oThis.num(t.swing_high_4h_6),
            swing_low_4h_6: oThis.num(t.swing_low_4h_6),
            adx_1h_14: oThis.num(t.adx_1h_14),
            adx_4h_14: oThis.num(t.adx_4h_14),
            macd_line_slope: t.macd_line_slope || null,
            vwap_1m: oThis.num(t.vwap_1m),
            vwap_5m: oThis.num(t.vwap_5m),
            vwap_15m: oThis.num(t.vwap_15m),
            vwap_1h: oThis.num(t.vwap_1h),
            vwap_4h: oThis.num(t.vwap_4h),
            vwap_1d: oThis.num(t.vwap_1d),
            ema_20_distance_pct: oThis.num(t.ema_20_distance_pct),
            ema_200_distance_pct: oThis.num(t.ema_200_distance_pct),
            bollinger_band_width: oThis.num(t.bollinger_band_width),
            bollinger_upper_band: oThis.num(t.bollinger_upper_band),
            bollinger_lower_band: oThis.num(t.bollinger_lower_band),
            bollinger_middle_band: oThis.num(t.bollinger_middle_band),
            open_interest_change_1h_pct: t.open_interest_change_1h != null ? oThis.num(t.open_interest_change_1h) : null,
            open_interest_change_6h_pct: t.open_interest_change_6h != null ? oThis.num(t.open_interest_change_6h) : null,
            open_interest_change_24h_pct: t.open_interest_change_24h != null ? oThis.num(t.open_interest_change_24h) : null,
            last_3_one_hr_candle_data: t.last_3_one_hr_candle_data != null ? t.last_3_one_hr_candle_data : null,
            btc_correlation_1h: t.btc_correlation_1h != null ? oThis.num(t.btc_correlation_1h) : null,
            btc_above_vwap_1h: t.btc_above_vwap_1h != null ? t.btc_above_vwap_1h : null,
            btc_macd_hist_1h: t.btc_macd_hist_1h != null ? oThis.num(t.btc_macd_hist_1h) : null,
            last_5_vwap_1h: t.last_5_vwap_1h != null ? t.last_5_vwap_1h : null,
        };
    }

    private async getTopTrendingPerpTokensFromDb(): Promise<any[]> {
        const db = await Postgres.getDbModels();
        const perpTradeDataModel: PerpTradeData = db.perpTradeData;
        const rows: any[] = await perpTradeDataModel.findLatestByOpenInterest();

        const perpTokenLimit = 50;
        const qualified: any[] = [];
        const fallback: any[] = [];

        for (const row of rows) {
            const openInterestUsd = row.open_interest_usd ? Number(row.open_interest_usd) : 0;
            const dayVolumeUsd = row.day_volume_usd ? Number(row.day_volume_usd) : 0;
            const passesPrimary = dayVolumeUsd >= 0.2 * openInterestUsd;
            const passesFallback = dayVolumeUsd >= 20_000_000;
            if (passesPrimary) qualified.push(row);
            else if (passesFallback) fallback.push(row);
            if (qualified.length >= perpTokenLimit) break;
        }

        const acquiredFromFallback = qualified.length < perpTokenLimit ? fallback.slice(0, perpTokenLimit - qualified.length) : [];
        const totalTokens = [...qualified.slice(0, perpTokenLimit), ...acquiredFromFallback];
        const filteredByOI = totalTokens.filter((t) => (t.open_interest_usd ? Number(t.open_interest_usd) : 0) >= 10_000_000);
        const filteredByLeverage = filteredByOI.filter((t) => (t.max_leverage ? Number(t.max_leverage) : 0) >= 5);

        const filteredByLiquidity = filteredByLeverage.filter((t) => {
            const bid = t.bid_liquidity_0_25pct != null ? Number(t.bid_liquidity_0_25pct) : 0;
            const ask = t.ask_liquidity_0_25pct != null ? Number(t.ask_liquidity_0_25pct) : 0;
            return bid >= 50_000 && ask >= 50_000;
        });

        // Sort by open interest USD in descending order
        const sortedByOI = filteredByLiquidity.sort((a, b) => {
            const aOI = a.open_interest_usd ? Number(a.open_interest_usd) : 0;
            const bOI = b.open_interest_usd ? Number(b.open_interest_usd) : 0;
            return bOI - aOI;
        });

        return sortedByOI.map((t) => this.mapDbRowToAnalysisInput(t));
    }

    private async fetchRumourData() {
        try {
            const db = await Postgres.getDbModels();
            const rumors = await db.rumors.getLatestRumors(20);
            return rumors || [];
        } catch (error) {
            Logger.error(`GetPerpTradingSuggestionService::fetchRumourData::Error fetching rumor data: ${JSON.stringify(error)}`);
            return [];
        }
    }

    private formatRumourData(rawRumors: any[]): any[] {
        if (!rawRumors || !Array.isArray(rawRumors)) return [];

        return rawRumors.map(rumor => ({
            title: rumor.title,
            description: rumor.description,
            confirmed: rumor.confirmed,
            createdAt: rumor.createdAt,
            updatedAt: rumor.updatedAt,
            hyperliquidAssetSymbols: rumor.hyperliquid_asset_symbols || [],
            sourceUrl: rumor.source_url,
            speculativeFlag: rumor.speculative_flag,
            hyperliquidAssetSentimentStats: rumor.hyperliquid_asset_sentiment_stats || []
        }));
    }

    private async prepareResponse() {
        const oThis = this;
        return ResponseHelper.success(oThis.result);
    }
}
