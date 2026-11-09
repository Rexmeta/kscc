import { seedResourceCenterDrafts } from "../server/resourceCenterSeeds";

const result = await seedResourceCenterDrafts();
console.log(`Resource center draft seeds: ${result.created} created, ${result.existing} already present.`);
