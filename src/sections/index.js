import { ForestSection } from './forest.js';
import { VillageSection } from './village.js';

/*
  The kinds of section the trail is made of. Each entry gives the class that builds it, its
  length in metres, and its style. The track blends styles across seams (see track.js), so every
  style must have the same keys:

  trailHalf  half-width of the trodden trail or road (m)
  curve      how far the trail winds, as the amplitude of its heading (rad)
  elev       how hilly it is, as a multiple of the default rise and fall
  density    tree density multiplier
  clearHalf  half-width of open ground kept free of trees (0 = only the trail and its verge)
  decor      decoration multiplier (lights, decorated trees)
*/
export const SECTION_TYPES = {
  forest: {
    cls: ForestSection,
    length: 100,
    style: { trailHalf: 1.45, curve: 0.8, elev: 1, density: 1, clearHalf: 0, decor: 1 },
  },
  village: {
    cls: VillageSection,
    length: 160,
    style: { trailHalf: 3.2, curve: 0.3, elev: 0.35, density: 1, clearHalf: 32, decor: 0 },
  },
};
