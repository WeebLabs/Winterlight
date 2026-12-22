import { Section } from './base.js';

/*
  Placeholder for the village interludes.

  The village style in sections/index.js already asks the track for a wider, straighter, flatter
  road and a clearing about 32 m either side, and the track blends into and out of it over 30 m
  at each seam, so the forest sections on either side thin out and make room. What is left is
  to fill the clearing: cabins, lamp posts, fences, a market tree, people. That goes in build(),
  using the same tools as the forest (this.track.worldAt, this.treeItem, Decor).

  Turn villages on with ?villages to see the clearings in the walk.
*/
export class VillageSection extends Section {
  build() {
    this.buildGround();
    this.items = this.scatterTrees();
    this.addTrees(this.items);
  }
}
