import { Command } from 'commander';
import Logger from '../../lib/Logger';
import Postgres from '../../lib/Postgres';
import Utils from '../../lib/Utils';
import moment from 'moment';

interface RumorsAPIResponse {
    rumours: RumorsAPIItem[];
    count: number;
}

interface RumorsAPIItem {
    id: string;
    title: string;
    description?: string;
    coinIds?: string[];
    confirmed: boolean;
    status: string;
    tags?: Array<{ name: string; style: { highlight: boolean } }>;
    group?: string;
    createdAt: string;
    updatedAt: string;
    creator: string;
    hyperliquidAssetSymbols?: string[];
    sourceUrl?: string;
    speculativeFlag: boolean;
    avatarUrl?: string;
    translations?: any[];
    hyperliquidAssetSentimentStats?: any[];
    pinned: boolean;
    clickCount: string;
    viewCount: string;
    shareCount: string;
}

async function populateRumors(): Promise<void> {
    Logger.info('Starting rumors population process');

    const rumorsModel = (await Postgres.getDbModels()).rumors;

    try {
        // Get the latest updated_at from our database
        const latestUpdatedAt = await rumorsModel.getLatestUpdatedAt();
        Logger.info(`Latest updated_at in database: ${latestUpdatedAt}`);

        let pageNumber = 1;
        const pageSize = 100; // Fetch in smaller batches
        let hasMoreData = true;
        let totalProcessed = 0;

        while (hasMoreData) {
            Logger.info(`Fetching page ${pageNumber} with page size ${pageSize}`);

            // Fetch data from rumors API
            const apiResponse = await fetchRumorsFromAPI(pageNumber, pageSize);

            if (!apiResponse || !apiResponse.rumours || apiResponse.rumours.length === 0) {
                Logger.info('No more rumors to process');
                hasMoreData = false;
                break;
            }

            Logger.info(`Fetched ${apiResponse.rumours.length} rumors from API`);

            // Process each rumor
            const rumorsToProcess = [];
            let shouldContinue = true;

            for (const rumor of apiResponse.rumours) {
                // If we have a latest updated_at, check if this rumor is newer
                if (latestUpdatedAt && moment(rumor.updatedAt).isSameOrBefore(moment(latestUpdatedAt))) {
                    Logger.info(`Reached rumors older than our latest updated_at. Stopping sync.`);
                    shouldContinue = false;
                    break;
                }

                // Transform API data to our database format
                const transformedRumor = {
                    id: rumor.id,
                    title: rumor.title,
                    description: rumor.description || null,
                    coin_ids: rumor.coinIds || null,
                    confirmed: rumor.confirmed,
                    status: rumor.status,
                    tags: rumor.tags || null,
                    group: rumor.group || null,
                    creator: rumor.creator,
                    hyperliquid_asset_symbols: rumor.hyperliquidAssetSymbols || null,
                    source_url: rumor.sourceUrl || null,
                    speculative_flag: rumor.speculativeFlag,
                    avatar_url: rumor.avatarUrl || `https://api.dicebear.com/9.x/pixel-art-neutral/svg?seed=${rumor.id}`,
                    translations: rumor.translations || null,
                    hyperliquid_asset_sentiment_stats: rumor.hyperliquidAssetSentimentStats || null,
                    pinned: rumor.pinned,
                    click_count: parseInt(rumor.clickCount) || 0,
                    view_count: parseInt(rumor.viewCount) || 0,
                    share_count: parseInt(rumor.shareCount) || 0,
                    createdAt: moment(rumor.createdAt).toDate(),
                    updatedAt: moment(rumor.updatedAt).toDate()
                };

                rumorsToProcess.push(transformedRumor);
            }

            if (rumorsToProcess.length > 0) {
                Logger.info(`Processing ${rumorsToProcess.length} rumors for page ${pageNumber}`);

                // Use bulk create with onDuplicate to handle both new and updated records
                await rumorsModel.bulkCreate(rumorsToProcess, {
                    onDuplicate: [
                        'title',
                        'description',
                        'coin_ids',
                        'confirmed',
                        'status',
                        'tags',
                        'group',
                        'creator',
                        'hyperliquid_asset_symbols',
                        'source_url',
                        'speculative_flag',
                        'avatar_url',
                        'translations',
                        'hyperliquid_asset_sentiment_stats',
                        'pinned',
                        'click_count',
                        'view_count',
                        'share_count',
                        'updated_at'
                    ]
                });
                totalProcessed += rumorsToProcess.length;

                Logger.info(`Successfully processed ${rumorsToProcess.length} rumors. Total processed: ${totalProcessed}`);
            }

            if (!shouldContinue) {
                Logger.info('Stopping sync as we reached older rumors');
                break;
            }

            // If we got fewer rumors than page size, we've reached the end
            if (apiResponse.rumours.length < pageSize) {
                Logger.info('Reached end of rumors data');
                hasMoreData = false;
            } else {
                pageNumber++;
                // Add a small delay to avoid overwhelming the API
                await Utils.sleep(1000);
            }
        }

        Logger.info(`Rumors population completed. Total processed: ${totalProcessed}`);

    } catch (error: any) {
        Logger.error(`Error in rumors population: ${JSON.stringify(error)}`);
        throw error;
    }
}

async function fetchRumorsFromAPI(pageNumber: number, pageSize: number): Promise<RumorsAPIResponse | null> {
    try {
        const requestBody = {
            pageNumber: pageNumber,
            pageSize: pageSize,
            sortBy: 1,
            tags: [],
            speculativeFlag: true,
            pinned: false
        };

        Logger.debug(`Fetching rumors from API with request: ${JSON.stringify(requestBody)}`);

        const response = await fetch('https://api.rumour.app/automatch.v1.RumourService/ListRumour', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(requestBody)
        });

        if (!response.ok) {
            throw new Error(`API request failed with status: ${response.status}`);
        }

        const data: RumorsAPIResponse = await response.json();
        Logger.debug(`API response received with ${data.rumours?.length || 0} rumors`);

        return data;

    } catch (error: any) {
        Logger.error(`Error fetching rumors from API: ${JSON.stringify(error)}`);
        throw error;
    }
}

// Main execution
populateRumors().then(() => {
    Logger.info('Rumors population process completed successfully');
    process.exit(0);
}).catch((error) => {
    Logger.error(`Rumors population process failed: ${JSON.stringify(error)}`);
    process.exit(1);
});
