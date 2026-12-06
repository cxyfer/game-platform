import type { CardId, TableZonesView } from '@platform/card-game-kit';
import type { SeatId } from '@platform/game-sdk';

export interface TablePlay {
  seat: SeatId;
  card: CardId;
}

export interface CardGameState {
  n: number;
  hands: CardId[][];
  deck: CardId[];
  discard: CardId[];
  tablePlays: TablePlay[];
  scores: number[];
  turn: SeatId;
  leader: SeatId;
  round: number;
  done: boolean;
}

export interface PlayCardCmd {
  t: 'play';
  card: CardId;
}

export type CardGameCmd = PlayCardCmd;

export type CardGameEvent =
  | { t: 'played'; seat: SeatId; card: CardId }
  | { t: 'roundWon'; winner: SeatId; round: number }
  | { t: 'ended' };

export interface CardGameView {
  n: number;
  turn: SeatId;
  leader: SeatId;
  round: number;
  done: boolean;
  scores: number[];
  tablePlays: TablePlay[];
  zones: TableZonesView<CardId>;
}
