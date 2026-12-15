import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { TERRAIN_RESOURCE, hexCenter, vertexPosition, type GameView } from '@hexsettle/engine';
import { CITY_POINTS, ResourceGlyph, SETTLEMENT_POINTS } from './icons';
import { PLAYER_COLORS, RESOURCE_COLORS, RESOURCE_LABELS, TERRAIN_COLORS } from './theme';

const SIZE = 60;
const PAD = 84;
const MAX_ZOOM = 4;
/** A press that ends up further than this (in pixels) from where it began is a drag, not a click. */
const DRAG_THRESHOLD = 8;

export interface Spots {
  roads: number[];
  settlements: number[];
  cities: number[];
  robber: number[];
  /** Hexes the robber may not go to right now. Shown dimmed; tapping one explains why. */
  robberBlocked: number[];
}

interface Props {
  game: GameView;
  you: number | null;
  /** Show build spots faintly: they are on offer, but nothing is forcing a choice. */
  quiet?: boolean;
  spots: Spots;
  /** Your starting settlement that can still be picked up and moved, if any. */
  movable?: number | null;
  onMove?(): void;
  onRoad(edge: number): void;
  onSettlement(vertex: number): void;
  onCity(vertex: number): void;
  onRobber(hex: number): void;
  onRobberBlocked?(hex: number): void;
}

type Point = { x: number; y: number };
type Box = { x: number; y: number; w: number; h: number };
type View = { k: number; cx: number; cy: number };

/** The segment from a to b with a bit trimmed off each end. */
function inset(a: Point, b: Point, amount: number): [Point, Point] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return [
    { x: a.x + dx * amount, y: a.y + dy * amount },
    { x: b.x - dx * amount, y: b.y - dy * amount },
  ];
}

/** How likely a number is, as the count of dice combinations that make it. */
const pips = (n: number) => 6 - Math.abs(7 - n);

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** Keep the zoomed window inside the whole board. */
function settle(view: View, base: Box): View {
  const k = clamp(view.k, 1, MAX_ZOOM);
  const w = base.w / k;
  const h = base.h / k;
  return {
    k,
    cx: clamp(view.cx, base.x + w / 2, base.x + base.w - w / 2),
    cy: clamp(view.cy, base.y + h / 2, base.y + base.h - h / 2),
  };
}

/**
 * Zooming and dragging the board: mouse wheel and drag on a computer, pinch
 * and drag on a touch screen. Works by changing the SVG's viewBox.
 */
function useZoomPan(base: Box, boardKey: string) {
  const svgRef = useRef<SVGSVGElement>(null);
  const home: View = { k: 1, cx: base.x + base.w / 2, cy: base.y + base.h / 2 };
  const [view, setView] = useState<View>(home);
  const pointers = useRef(new Map<number, Point>());
  /** Where each press began. */
  const starts = useRef(new Map<number, Point>());
  const dragged = useRef(0);
  const baseRef = useRef(base);
  baseRef.current = base;

  // A different board (new game, new map size) starts zoomed out.
  useEffect(() => setView(home), [boardKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const toBoard = (clientX: number, clientY: number): Point | null => {
    const matrix = svgRef.current?.getScreenCTM();
    if (!matrix) return null;
    const p = new DOMPoint(clientX, clientY).matrixTransform(matrix.inverse());
    return { x: p.x, y: p.y };
  };
  const unitsPerPixel = () => 1 / (svgRef.current?.getScreenCTM()?.a ?? 1);

  /** Zoom by `factor`, keeping the board point under (clientX, clientY) where it is. */
  const zoomAt = (clientX: number, clientY: number, factor: number) => {
    const anchor = toBoard(clientX, clientY);
    setView((v) => {
      const k = clamp(v.k * factor, 1, MAX_ZOOM);
      if (!anchor || k === v.k) return v;
      const ratio = v.k / k;
      return settle({ k, cx: anchor.x + (v.cx - anchor.x) * ratio, cy: anchor.y + (v.cy - anchor.y) * ratio }, baseRef.current);
    });
  };

  const zoomBy = (factor: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (rect) zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, factor);
  };

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      zoomAt(event.clientX, event.clientY, Math.exp(-event.deltaY * 0.0016));
    };
    // React attaches wheel listeners as passive, which cannot stop the page from scrolling.
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    // A first finger means no other is down: forget any whose lift was never reported (a system
    // gesture can swallow it), or this tap would be read as a pinch.
    if (event.isPrimary) {
      pointers.current.clear();
      starts.current.clear();
    }
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    starts.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 1) dragged.current = 0;
  };

  const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const last = pointers.current.get(event.pointerId);
    if (!last) return;
    const now = { x: event.clientX, y: event.clientY };
    const others = [...pointers.current.entries()].filter(([id]) => id !== event.pointerId).map(([, p]) => p);
    pointers.current.set(event.pointerId, now);
    // Measured from where the press began: a fingertip trembles as it taps, and adding up
    // every little movement would turn a tap into a drag and lose the click.
    const start = starts.current.get(event.pointerId) ?? last;
    dragged.current = Math.max(dragged.current, Math.hypot(now.x - start.x, now.y - start.y));
    if (dragged.current <= DRAG_THRESHOLD) return;
    // Capture only once it is clearly a drag; capturing earlier would swallow clicks on the board.
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId);

    if (others.length === 0) {
      const scale = unitsPerPixel();
      setView((v) => settle({ ...v, cx: v.cx - (now.x - last.x) * scale, cy: v.cy - (now.y - last.y) * scale }, baseRef.current));
    } else {
      // Two fingers: the change in their distance is the zoom.
      const other = others[0];
      const before = Math.hypot(last.x - other.x, last.y - other.y);
      const after = Math.hypot(now.x - other.x, now.y - other.y);
      if (before > 0) zoomAt((now.x + other.x) / 2, (now.y + other.y) / 2, after / before);
    }
  };

  const onPointerEnd = (event: ReactPointerEvent<SVGSVGElement>) => {
    pointers.current.delete(event.pointerId);
    starts.current.delete(event.pointerId);
  };

  /** The click that ends a drag must not place a piece. */
  const onClickCapture = (event: { stopPropagation(): void }) => {
    if (dragged.current > DRAG_THRESHOLD) event.stopPropagation();
    dragged.current = 0;
  };

  const w = base.w / view.k;
  const h = base.h / view.k;
  return {
    svgRef,
    zoomed: view.k > 1.01,
    viewBox: `${view.cx - w / 2} ${view.cy - h / 2} ${w} ${h}`,
    zoomIn: () => zoomBy(1.5),
    zoomOut: () => zoomBy(1 / 1.5),
    reset: () => setView(home),
    handlers: { onPointerDown, onPointerMove, onPointerUp: onPointerEnd, onPointerCancel: onPointerEnd, onClickCapture },
  };
}

/** True while the screen is taller than it is wide. */
function usePortrait(): boolean {
  const query = '(orientation: portrait)';
  const [portrait, setPortrait] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setPortrait(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return portrait;
}

/** A map this many times wider than tall is stood on end on an upright screen. */
const TURN_RATIO = 1.6;

export function Board({ game, you, quiet = false, spots, movable = null, onMove, onRoad, onSettlement, onCity, onRobber, onRobberBlocked }: Props) {
  const { board } = game;
  const portrait = usePortrait();
  const flat = board.vertices.map((v) => vertexPosition(v, SIZE));
  const span = (values: number[]) => Math.max(...values) - Math.min(...values);
  // A long, narrow map on an upright phone would be tiny, so it is drawn running top to bottom.
  const turned = portrait && span(flat.map((p) => p.x)) > TURN_RATIO * span(flat.map((p) => p.y));
  const place = (p: Point): Point => (turned ? { x: p.y, y: p.x } : p);
  const centers = board.hexes.map((h) => place(hexCenter(h, SIZE)));
  const points = flat.map(place);
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const base: Box = {
    x: Math.min(...xs) - PAD,
    y: Math.min(...ys) - PAD,
    w: Math.max(...xs) - Math.min(...xs) + 2 * PAD,
    h: Math.max(...ys) - Math.min(...ys) + 2 * PAD,
  };
  const boardKey = `${turned ? 'turned:' : ''}${board.rows.join(',')}:${board.hexes.map((h) => `${h.terrain[0]}${h.number ?? 0}`).join('')}`;
  const zoom = useZoomPan(base, boardKey);

  const ports = board.ports.map((port) => {
    const edge = board.edges[port.edge];
    const [a, b] = edge.vertices.map((v) => points[v]);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const c = centers[edge.hexes[0]];
    const length = Math.hypot(mid.x - c.x, mid.y - c.y);
    const at = { x: mid.x + ((mid.x - c.x) / length) * 46, y: mid.y + ((mid.y - c.y) / length) * 46 };
    const mine = you !== null && edge.vertices.some((v) => game.buildings[v]?.owner === you);
    return { ...port, a, b, at, mine };
  });

  const roll = game.dice ? game.dice[0] + game.dice[1] : null;
  const producing = roll === null || roll === 7 ? [] : board.hexes.filter((h) => h.number === roll && h.id !== game.robberHex);
  const hexPoints = (hexId: number) => board.hexes[hexId].vertices.map((v) => `${points[v].x},${points[v].y}`).join(' ');
  const robberHex = board.hexes[game.robberHex];
  const robberAt = {
    x: centers[game.robberHex].x + (robberHex.number === null ? 0 : 30),
    y: centers[game.robberHex].y + (robberHex.number === null ? 4 : 6),
  };

  return (
    <>
      <svg
        ref={zoom.svgRef}
        className={['board', zoom.zoomed ? 'zoomed' : '', quiet ? 'quiet' : ''].join(' ')}
        viewBox={zoom.viewBox}
        // Possible building spots are drawn in the viewer's own color.
        style={{ '--me': you === null ? '#fff' : PLAYER_COLORS[you].fill } as CSSProperties}
        role="img"
        aria-label="Game board"
        {...zoom.handlers}
      >
        <g>
          {ports.map((port) => {
            const any = port.type === 'any';
            const label = any
              ? '3:1 port: trade 3 of any one resource for 1 of your choice'
              : `${RESOURCE_LABELS[port.type as keyof typeof RESOURCE_LABELS]} port: trade 2 ${port.type} for 1 of your choice`;
            return (
              <g key={port.edge} className={port.mine ? 'port-group port-mine' : 'port-group'}>
                <title>{label + (port.mine ? ' (yours)' : '')}</title>
                <line className="pier" x1={port.a.x} y1={port.a.y} x2={port.at.x} y2={port.at.y} />
                <line className="pier" x1={port.b.x} y1={port.b.y} x2={port.at.x} y2={port.at.y} />
                <circle className="pier-post" cx={port.a.x} cy={port.a.y} r={6} />
                <circle className="pier-post" cx={port.b.x} cy={port.b.y} r={6} />
                <circle
                  className="port"
                  cx={port.at.x}
                  cy={port.at.y}
                  r={24}
                  style={{ stroke: any ? '#7d6c45' : RESOURCE_COLORS[port.type as keyof typeof RESOURCE_COLORS] }}
                />
                {any ? (
                  <>
                    <text className="port-text port-ratio" x={port.at.x} y={port.at.y + 2}>
                      3:1
                    </text>
                    <text className="port-text" x={port.at.x} y={port.at.y + 13}>
                      any
                    </text>
                  </>
                ) : (
                  <>
                    <g transform={`translate(${port.at.x} ${port.at.y - 7}) scale(0.85)`}>
                      <ResourceGlyph resource={port.type as keyof typeof RESOURCE_COLORS} />
                    </g>
                    <text className="port-text port-ratio" x={port.at.x} y={port.at.y + 16}>
                      2:1
                    </text>
                  </>
                )}
              </g>
            );
          })}
        </g>

        <g>
          {board.hexes.map((hex) => {
            const c = centers[hex.id];
            const resource = TERRAIN_RESOURCE[hex.terrain];
            const hot = hex.number === 6 || hex.number === 8;
            return (
              <g key={hex.id}>
                <polygon className="hex" points={hexPoints(hex.id)} fill={TERRAIN_COLORS[hex.terrain]} />
                {resource && (
                  <g transform={`translate(${c.x} ${c.y - 27}) scale(1.15)`} opacity={0.9}>
                    <ResourceGlyph resource={resource} />
                  </g>
                )}
                {hex.number !== null && (
                  <g transform={`translate(${c.x} ${c.y + 12})`}>
                    <circle className="token" r={18} />
                    <text className={hot ? 'token-text token-hot' : 'token-text'} y={4}>
                      {hex.number}
                    </text>
                    {Array.from({ length: pips(hex.number) }, (_, i) => (
                      <circle
                        key={i}
                        className={hot ? 'pip pip-hot' : 'pip'}
                        cx={(i - (pips(hex.number!) - 1) / 2) * 5}
                        cy={11}
                        r={1.6}
                      />
                    ))}
                  </g>
                )}
              </g>
            );
          })}
        </g>

        {/* Hexes that just paid out flash once; the key restarts the flash on each new roll. */}
        <g key={`${game.turnNumber}:${roll}`}>
          {producing.map((hex) => (
            <polygon key={hex.id} className="hex-glow" points={hexPoints(hex.id)} />
          ))}
        </g>

        <g>
          {spots.robberBlocked.map((hexId) => (
            <polygon key={hexId} className="hex-blocked" points={hexPoints(hexId)} onClick={() => onRobberBlocked?.(hexId)} />
          ))}
          {spots.robber.map((hexId) => (
            <polygon key={hexId} className="spot spot-hex" points={hexPoints(hexId)} onClick={() => onRobber(hexId)} />
          ))}
        </g>

        <g className="robber" style={{ transform: `translate(${robberAt.x}px, ${robberAt.y}px)` }}>
          <ellipse cx={0} cy={6} rx={9} ry={13} />
          <circle cx={0} cy={-11} r={7} />
          <rect x={-11} y={15} width={22} height={5} rx={2} />
        </g>

        <g>
          {board.edges.map((edge) => {
            const owner = game.roads[edge.id];
            if (owner === null) return null;
            const [a, b] = inset(points[edge.vertices[0]], points[edge.vertices[1]], 0.2);
            return (
              <g key={edge.id} className="piece-in">
                <line className="road-edge" x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
                <line className="road" x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={PLAYER_COLORS[owner].fill} />
              </g>
            );
          })}
        </g>

        <g>
          {spots.roads.map((edgeId) => {
            const edge = board.edges[edgeId];
            const [a, b] = inset(points[edge.vertices[0]], points[edge.vertices[1]], 0.22);
            return (
              // A road spot is a small circle halfway along the edge; the whole edge takes the press.
              <g key={edgeId} className="spot" onClick={() => onRoad(edgeId)}>
                <circle className="spot-dot spot-road" cx={(a.x + b.x) / 2} cy={(a.y + b.y) / 2} r={7} />
                <line className="spot-hit" x1={a.x} y1={a.y} x2={b.x} y2={b.y} strokeWidth={26} />
              </g>
            );
          })}
        </g>

        <g>
          {game.buildings.map((building, vertex) => {
            if (!building) return null;
            const p = points[vertex];
            return (
              // Keyed by type too, so upgrading to a city plays the arrival animation again.
              <g key={`${vertex}:${building.type}`} transform={`translate(${p.x} ${p.y})`}>
                <polygon
                  className="building piece-in"
                  points={building.type === 'city' ? CITY_POINTS : SETTLEMENT_POINTS}
                  fill={PLAYER_COLORS[building.owner].fill}
                />
              </g>
            );
          })}
        </g>

        <g>
          {spots.settlements.map((vertex) => (
            <g key={vertex} className="spot" onClick={() => onSettlement(vertex)}>
              <circle className="spot-dot" cx={points[vertex].x} cy={points[vertex].y} r={10} />
              <circle className="spot-hit" cx={points[vertex].x} cy={points[vertex].y} r={20} />
            </g>
          ))}
          {movable !== null && points[movable] && (
            <g className="spot spot-move" onClick={onMove}>
              <title>Pick this settlement back up to move it</title>
              <circle className="spot-move-ring" cx={points[movable].x} cy={points[movable].y - 1} r={19} />
              <circle className="spot-hit" cx={points[movable].x} cy={points[movable].y} r={22} />
            </g>
          )}
          {spots.cities.map((vertex) => (
            <g key={vertex} className="spot" onClick={() => onCity(vertex)}>
              <circle className="spot-ring" cx={points[vertex].x} cy={points[vertex].y - 1} r={19} />
              <circle className="spot-hit" cx={points[vertex].x} cy={points[vertex].y} r={22} />
            </g>
          ))}
        </g>
      </svg>

      <div className="zoom-controls">
        <button className="btn btn-round" onClick={zoom.zoomIn} aria-label="Zoom in" title="Zoom in">
          +
        </button>
        <button className="btn btn-round" onClick={zoom.zoomOut} disabled={!zoom.zoomed} aria-label="Zoom out" title="Zoom out">
          −
        </button>
        {zoom.zoomed && (
          <button className="btn btn-small" onClick={zoom.reset}>
            Fit
          </button>
        )}
      </div>
    </>
  );
}
