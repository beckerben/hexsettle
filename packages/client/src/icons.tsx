import type { Resource } from '@hexsettle/engine';

/** Resource drawing in a box from -12 to 12, for use inside any SVG. */
export function ResourceGlyph({ resource }: { resource: Resource }) {
  const line = { stroke: '#2b2b2b', strokeWidth: 1.2, strokeLinejoin: 'round' as const };
  switch (resource) {
    case 'wood':
      return (
        <g {...line}>
          <rect x={-2} y={4} width={4} height={6} fill="#8a5a33" />
          <polygon points="0,-11 8,5 -8,5" fill="#1f6b3c" />
        </g>
      );
    case 'brick':
      return (
        <g {...line} fill="#b9502c">
          <rect x={-10} y={-7} width={9} height={6} rx={1} />
          <rect x={1} y={-7} width={9} height={6} rx={1} />
          <rect x={-5} y={1} width={10} height={6} rx={1} />
        </g>
      );
    case 'sheep':
      return (
        <g {...line}>
          <line x1={-4} y1={5} x2={-4} y2={10} strokeWidth={1.8} />
          <line x1={3} y1={5} x2={3} y2={10} strokeWidth={1.8} />
          <ellipse cx={-1} cy={1} rx={8} ry={6} fill="#fff" />
          <circle cx={7} cy={-3} r={3.4} fill="#3a3a3a" />
        </g>
      );
    case 'wheat':
      return (
        <g {...line}>
          <line x1={0} y1={11} x2={0} y2={-4} strokeWidth={1.6} stroke="#8a6a00" />
          {[-8, -3, 2].map((y) => (
            <g key={y} fill="#e0a800">
              <ellipse cx={-3.6} cy={y} rx={2.2} ry={4} transform={`rotate(-28 -3.6 ${y})`} />
              <ellipse cx={3.6} cy={y} rx={2.2} ry={4} transform={`rotate(28 3.6 ${y})`} />
            </g>
          ))}
        </g>
      );
    case 'ore':
      return (
        <g {...line}>
          <polygon points="-10,7 -5,-5 2,-10 10,-1 8,7" fill="#6f7785" />
          <polygon points="-5,-5 2,-10 1,0 -4,3" fill="#a9b1be" />
        </g>
      );
  }
}

export function ResourceIcon({ resource, size = 22 }: { resource: Resource; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="-13 -13 26 26" aria-hidden="true">
      <ResourceGlyph resource={resource} />
    </svg>
  );
}

export const SETTLEMENT_POINTS = '-9,8 -9,-3 0,-11 9,-3 9,8';
export const CITY_POINTS = '-14,9 -14,-5 -7,-12 0,-5 0,-1 14,-1 14,9';
