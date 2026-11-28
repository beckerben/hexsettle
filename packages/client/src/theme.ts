import type { Resource, Terrain } from '@hexsettle/engine';

/** One color per seat. `ink` is the text color that reads on top of `fill`. */
export const PLAYER_COLORS: { name: string; fill: string; ink: string }[] = [
  { name: 'Red', fill: '#d8433b', ink: '#fff' },
  { name: 'Blue', fill: '#2f6fd6', ink: '#fff' },
  { name: 'Orange', fill: '#f28c28', ink: '#fff' },
  { name: 'White', fill: '#f4f1ea', ink: '#222' },
  { name: 'Green', fill: '#2a9d5c', ink: '#fff' },
  { name: 'Purple', fill: '#8a4fc7', ink: '#fff' },
  { name: 'Teal', fill: '#17b3b0', ink: '#fff' },
  { name: 'Pink', fill: '#ec6aa9', ink: '#fff' },
  { name: 'Brown', fill: '#7b4a22', ink: '#fff' },
  { name: 'Slate', fill: '#565a6b', ink: '#fff' },
];

export const TERRAIN_COLORS: Record<Terrain, string> = {
  forest: '#3f8f5a',
  hills: '#cf7a4b',
  pasture: '#a5d36c',
  fields: '#efd060',
  mountains: '#9aa1ad',
  desert: '#e6d5a8',
};

export const RESOURCE_COLORS: Record<Resource, string> = {
  wood: '#3f8f5a',
  brick: '#cf7a4b',
  sheep: '#a5d36c',
  wheat: '#efd060',
  ore: '#9aa1ad',
};

export const RESOURCE_LABELS: Record<Resource, string> = {
  wood: 'Wood',
  brick: 'Brick',
  sheep: 'Sheep',
  wheat: 'Wheat',
  ore: 'Ore',
};
