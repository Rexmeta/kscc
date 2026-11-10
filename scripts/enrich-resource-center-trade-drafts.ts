import { enrichResourceCenterTradeDrafts } from "../server/resourceCenterTradeDrafts";

const result = await enrichResourceCenterTradeDrafts();
console.log(`Resource center trade drafts enriched: ${result.updated}; skipped safely: ${result.skipped}.`);
