import type { TrumpSuit } from '@mini-bridge/rules';

const TRUMP_SYMBOLS: Readonly<Record<TrumpSuit, string>> = {
  S: '♠',
  H: '♥',
  D: '♦',
  C: '♣',
  NT: 'NT',
};

export function formatContractLabel(trump: TrumpSuit, targetTricks: number): string {
  return `${targetTricks - 6}${TRUMP_SYMBOLS[trump]}`;
}
