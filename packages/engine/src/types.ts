export const RESOURCES = ['wood', 'brick', 'sheep', 'wheat', 'ore'] as const;
export type Resource = (typeof RESOURCES)[number];
export type ResourceBag = Record<Resource, number>;

export type Terrain = 'forest' | 'hills' | 'pasture' | 'fields' | 'mountains' | 'desert';

export const TERRAIN_RESOURCE: Record<Terrain, Resource | null> = {
  forest: 'wood',
  hills: 'brick',
  pasture: 'sheep',
  fields: 'wheat',
  mountains: 'ore',
  desert: null,
};

export const DEV_CARDS = ['knight', 'victoryPoint', 'roadBuilding', 'yearOfPlenty', 'monopoly'] as const;
export type DevCard = (typeof DEV_CARDS)[number];

/** A port trades a specific resource 2:1, or any resource 3:1. */
export type PortType = Resource | 'any';

export function emptyBag(): ResourceBag {
  return { wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 0 };
}

export function bagTotal(bag: ResourceBag): number {
  let n = 0;
  for (const r of RESOURCES) n += bag[r];
  return n;
}

export function hasAll(bag: ResourceBag, cost: Partial<ResourceBag>): boolean {
  for (const r of RESOURCES) if (bag[r] < (cost[r] ?? 0)) return false;
  return true;
}

export function isResource(x: unknown): x is Resource {
  return typeof x === 'string' && (RESOURCES as readonly string[]).includes(x);
}
