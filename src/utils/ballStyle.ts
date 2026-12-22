import type { BallEvent } from '../types.ts';

export interface BallChipMeta {
  /** Short symbol rendered inside the circular/rounded chip (e.g. "4", "6", "W", "WD", "0"). */
  label: string;
  /** Accessible full description for screen readers. */
  ariaLabel: string;
  /** Tailwind utility classes referencing centralized dark-theme tokens in index.css. */
  className: string;
  /** Semantic bucket used for optional feed filtering. */
  category: 'wicket' | 'boundary' | 'extra' | 'regular';
}

/**
 * Maps a simulated delivery to its chip label and high-contrast dark-theme color:
 * - Wicket      -> red
 * - Six (6)     -> green
 * - Four (4)    -> blue
 * - Wide/NoBall -> orange
 * - Dot (0)     -> grey
 * - 1/2/3/Bye   -> clean neutral dark slate
 */
export function getBallChipMeta(ball: BallEvent): BallChipMeta {
  if (ball.isWicket) {
    return {
      label: 'W',
      ariaLabel: `Wicket (${ball.wicketType ?? 'out'})`,
      className: 'bg-chip-wicket text-white border border-chip-wicket-border/50',
      category: 'wicket',
    };
  }

  if (ball.extras === 'wide') {
    return {
      label: 'WD',
      ariaLabel: `Wide ball, ${ball.totalRuns} extra run`,
      className: 'bg-chip-extra text-white border border-chip-extra-border/50',
      category: 'extra',
    };
  }

  if (ball.extras === 'no-ball') {
    const label = ball.runs > 0 ? `NB+${ball.runs}` : 'NB';
    return {
      label,
      ariaLabel: `No ball, ${ball.totalRuns} total runs`,
      className: 'bg-chip-extra text-white border border-chip-extra-border/50',
      category: 'extra',
    };
  }

  if (ball.runs === 6) {
    return {
      label: '6',
      ariaLabel: 'Six runs',
      className: 'bg-chip-six text-white border border-chip-six-border/50',
      category: 'boundary',
    };
  }

  if (ball.runs === 4) {
    return {
      label: '4',
      ariaLabel: 'Four runs',
      className: 'bg-chip-four text-white border border-chip-four-border/50',
      category: 'boundary',
    };
  }

  if (ball.extras === 'bye') {
    return {
      label: `${ball.extraRuns}B`,
      ariaLabel: `${ball.extraRuns} bye run${ball.extraRuns === 1 ? '' : 's'}`,
      className: 'bg-chip-bye-bg text-chip-bye-text border border-chip-bye-border/70',
      category: 'extra',
    };
  }

  if (ball.totalRuns === 0) {
    return {
      label: '•',
      ariaLabel: 'Dot ball',
      className: 'bg-chip-dot-bg text-chip-dot-text border border-chip-dot-border/60',
      category: 'regular',
    };
  }

  return {
    label: String(ball.runs),
    ariaLabel: `${ball.runs} run${ball.runs === 1 ? '' : 's'}`,
    className: 'bg-chip-run-bg text-chip-run-text border border-chip-run-border',
    category: 'regular',
  };
}
