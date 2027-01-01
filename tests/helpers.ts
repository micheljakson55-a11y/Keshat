import { expect } from 'vitest';
import {
  applyMove,
  createGame,
  makeTimeControl,
  type GameActionResult,
  type GameState,
  type MoveInput,
  type PlayerInfo,
} from '../src/shared/index.js';

export const WHITE: PlayerInfo = { id: 'u-white', displayName: 'سارة', rating: 1600 };
export const BLACK: PlayerInfo = { id: 'u-black', displayName: 'خالد', rating: 1550 };
export const STRANGER: PlayerInfo = { id: 'u-stranger', displayName: 'غريب' };
export const T0 = 1_700_000_000_000;

export function newGame(overrides: Partial<Parameters<typeof createGame>[0]> = {}): GameState {
  return createGame({
    id: 'game-1',
    timeControl: makeTimeControl(5, 3), // 5+3 blitz
    nowMs: T0,
    white: WHITE,
    black: BLACK,
    ...overrides,
  });
}

/** Game from a custom FEN with a generous clock so time never interferes. */
export function fenGame(fen: string, overrides: Partial<Parameters<typeof createGame>[0]> = {}): GameState {
  return newGame({ initialFen: fen, timeControl: makeTimeControl(30, 0), ...overrides });
}

/** Play UCI-ish moves ("e2e4", "a7a8q"), 1s of thinking each, from startMs. */
export function play(state: GameState, moves: string[], startMs = T0): GameState {
  let current = state;
  moves.forEach((uci, i) => {
    const seated = current.players[current.turn];
    if (!seated) throw new Error(`no player seated for ${current.turn}`);
    const move: MoveInput = {
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      ...(uci[4] ? { promotion: uci[4] as MoveInput['promotion'] } : {}),
    };
    const result = applyMove(current, seated.id, move, startMs + (i + 1) * 1000);
    if (!result.ok) throw new Error(`move ${uci} failed: ${result.error} ${result.message}`);
    current = result.state;
  });
  return current;
}

/**
 * Assert an action failed with `error`, returned the state deep-equal to the
 * input, and did not mutate the input. (The documented exception — a flag
 * fall settling the game with error 'timeout' — is asserted separately.)
 */
export function expectRejectedUnchanged(
  input: GameState,
  act: () => GameActionResult,
  error: string,
): void {
  const snapshot = structuredClone(input);
  const result = act();
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error).toBe(error);
  expect(result.state).toEqual(snapshot);
  expect(input).toEqual(snapshot);
}
