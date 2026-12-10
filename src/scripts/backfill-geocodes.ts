import { extractPublicAddress, geocodePublicAddress } from '../lib/geocoding';
import { getCampaignsWithoutCoordinates, recordCampaignGeocodeStatus, saveCampaignCoordinates } from '../lib/db';

const limit = Math.max(1, Math.min(500, Number(process.env.GEOCODE_LIMIT || 100)));
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  if (!process.env.NAVER_MAPS_CLIENT_SECRET) {
    throw new Error('NAVER_MAPS_CLIENT_SECRET is required. Do not put it in .env.example or client-side variables.');
  }

  const campaigns = await getCampaignsWithoutCoordinates(limit);
  const result = { checked: campaigns.length, verified: 0, noAddress: 0, notFound: 0, failed: 0 };
  for (const campaign of campaigns) {
    const address = extractPublicAddress(campaign.mission, campaign.description, campaign.location);
    if (!address) {
      await recordCampaignGeocodeStatus(campaign.id, 'no-address');
      result.noAddress += 1;
      continue;
    }

    try {
      const coordinates = await geocodePublicAddress(address);
      if (!coordinates) {
        await recordCampaignGeocodeStatus(campaign.id, 'not-found');
        result.notFound += 1;
      } else {
        await saveCampaignCoordinates(campaign.id, coordinates);
        result.verified += 1;
      }
    } catch (error) {
      console.error(`[geocode] ${campaign.id}:`, error instanceof Error ? error.message : error);
      await recordCampaignGeocodeStatus(campaign.id, 'failed');
      result.failed += 1;
    }
    // Bound request rate; a saved coordinate is never requested again.
    await sleep(250);
  }
  console.log(JSON.stringify(result));
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
