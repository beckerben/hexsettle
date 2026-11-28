import { useEffect, useRef, useState } from 'react';
import type { RoomView } from '@hexsettle/engine';

/**
 * Sound effects, synthesized in the browser so there are no audio files to
 * load. Browsers only allow sound after the person has clicked or tapped, so
 * the audio context is created on the first such gesture.
 */

const MUTE_KEY = 'hexsettle.muted';
let context: AudioContext | null = null;
let muted = false;
try {
  muted = localStorage.getItem(MUTE_KEY) === '1';
} catch {
  // storage unavailable: start with sound on
}

function audio(): AudioContext | null {
  if (muted) return null;
  if (!context) {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      context = new Ctor();
    } catch {
      return null;
    }
  }
  if (context.state === 'suspended') void context.resume();
  return context.state === 'closed' ? null : context;
}

if (typeof window !== 'undefined') {
  // Wake the audio system on the first tap, so the first real sound is not lost.
  window.addEventListener('pointerdown', () => audio(), { once: true, capture: true });
}

function tone(freq: number, at: number, length: number, type: OscillatorType = 'sine', volume = 0.12, slideTo?: number): void {
  const ctx = audio();
  if (!ctx) return;
  const start = ctx.currentTime + at;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, start + length);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(volume, start + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
  osc.connect(gain).connect(ctx.destination);
  osc.start(start);
  osc.stop(start + length + 0.02);
}

function click(at: number, volume = 0.2, pitch = 1800): void {
  const ctx = audio();
  if (!ctx) return;
  const start = ctx.currentTime + at;
  const length = 0.035;
  const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * length), ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = pitch;
  const gain = ctx.createGain();
  gain.gain.value = volume;
  source.connect(filter).connect(gain).connect(ctx.destination);
  source.start(start);
}

export const sfx = {
  dice() {
    // A handful of rattles that slow down, like dice settling.
    [0, 0.05, 0.11, 0.18, 0.27, 0.38].forEach((t, i) => click(t, 0.22, 1400 + ((i * 337) % 900)));
  },
  // Placing sounds sit in the middle of the range: the first version was a low thud that small
  // laptop and phone speakers could barely reproduce.
  road() {
    // Two quick knocks, like setting a wooden piece down.
    click(0, 0.4, 1200);
    tone(440, 0, 0.09, 'triangle', 0.22, 300);
    click(0.09, 0.3, 1500);
    tone(520, 0.09, 0.1, 'triangle', 0.18, 360);
  },
  build() {
    // A settlement: a knock and a short rising pair of notes.
    click(0, 0.4, 1000);
    tone(523, 0, 0.12, 'triangle', 0.2);
    tone(784, 0.1, 0.2, 'triangle', 0.2);
  },
  city() {
    // A city: the same idea, fuller.
    click(0, 0.4, 900);
    tone(523, 0, 0.14, 'triangle', 0.2);
    tone(659, 0.09, 0.14, 'triangle', 0.2);
    tone(1047, 0.18, 0.3, 'triangle', 0.2);
  },
  yourTurn() {
    // A three-note rising bell, louder than anything else in the game and the only sound with
    // this shape, so it is recognizable from across the room. Each note has an octave on top
    // to give it a bell's ring, which also carries on small phone speakers.
    const notes: [number, number, number][] = [
      [784, 0, 0.22],
      [988, 0.14, 0.22],
      [1319, 0.28, 0.6],
    ];
    for (const [freq, at, length] of notes) {
      tone(freq, at, length, 'triangle', 0.34);
      tone(freq * 2, at, length * 0.7, 'sine', 0.12);
    }
  },
  robber() {
    tone(196, 0, 0.22, 'sawtooth', 0.07);
    tone(147, 0.2, 0.36, 'sawtooth', 0.07);
  },
  offer() {
    tone(520, 0, 0.09, 'triangle', 0.12);
    tone(780, 0.1, 0.12, 'triangle', 0.12);
  },
  cards() {
    tone(980, 0, 0.07, 'sine', 0.08);
    tone(1240, 0.06, 0.08, 'sine', 0.08);
  },
  chat() {
    // A soft double blip, unlike any game sound.
    tone(1175, 0, 0.06, 'sine', 0.13);
    tone(1568, 0.07, 0.1, 'sine', 0.13);
  },
  win() {
    [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.14, 0.34, 'triangle', 0.14));
  },
  tick() {
    click(0, 0.12, 2600);
  },
};

export function useMute(): [boolean, () => void] {
  const [value, setValue] = useState(muted);
  const toggle = () => {
    muted = !muted;
    try {
      localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
    } catch {
      // not remembered, but still applies for this visit
    }
    setValue(muted);
    if (!muted) sfx.build();
  };
  return [value, toggle];
}

/** Who the table is waiting on, or null when it is several people or nobody. */
export function actingSeat(room: RoomView): number | null {
  const game = room.game;
  if (!game || game.phase === 'gameOver' || game.phase === 'discard') return null;
  return game.phase === 'specialBuild' ? (game.specialBuildQueue[0] ?? null) : game.currentPlayer;
}

interface Snapshot {
  code: string;
  rollKey: string;
  roads: number;
  settlements: number;
  cities: number;
  robberHex: number;
  tradeOpen: boolean;
  myTurn: boolean;
  myCards: number;
  over: boolean;
}

function snapshot(room: RoomView): Snapshot | null {
  const game = room.game;
  if (!game) return null;
  const me = room.you === null ? null : game.players[room.you];
  const mustDiscard = room.you !== null && game.phase === 'discard' && game.pendingDiscards[room.you] !== undefined;
  return {
    code: room.code,
    rollKey: game.dice ? `${game.turnNumber}:${game.dice.join('-')}` : '',
    roads: game.roads.filter((r) => r !== null).length,
    settlements: game.buildings.filter((b) => b?.type === 'settlement').length,
    cities: game.buildings.filter((b) => b?.type === 'city').length,
    robberHex: game.robberHex,
    tradeOpen: game.trade !== null,
    myTurn: (room.you !== null && actingSeat(room) === room.you) || mustDiscard,
    myCards: me?.resourceCount ?? 0,
    over: game.phase === 'gameOver',
  };
}

/** Plays a sound for each thing that changed since the last update from the server. */
export function useGameSounds(room: RoomView): void {
  const previous = useRef<Snapshot | null>(null);
  useEffect(() => {
    const now = snapshot(room);
    const before = previous.current;
    previous.current = now;
    // No sound for the first view of a game (joining or refreshing mid-way).
    if (!now || !before || before.code !== now.code) return;
    if (now.over && !before.over) return sfx.win();
    if (now.rollKey && now.rollKey !== before.rollKey) sfx.dice();
    else if (now.robberHex !== before.robberHex) sfx.robber();
    else if (now.cities > before.cities) sfx.city();
    else if (now.settlements > before.settlements) sfx.build();
    else if (now.roads > before.roads) sfx.road();
    else if (now.tradeOpen && !before.tradeOpen) sfx.offer();
    else if (now.myCards > before.myCards) sfx.cards();
    if (now.myTurn && !before.myTurn) sfx.yourTurn();
  }, [room]);
}
