import type { BallEvent } from '../types.ts';

export interface BallChipMeta {
  /** Short symbol rendered inside the circular/rounded chip (e.g. "4", "6", "W", "WD", "0"). */
  label: string;
  /** Accessible full description for screen readers. */
  ariaLabel: string;
  /** Tailwind utility classes matching the requested color scheme. */
  className: string;
  /** Semantic bucket used for optional feed filtering. */
  category: 'wicket' | 'boundary' | 'extra' | 'regular';
}

/**
 * Maps a simulated delivery to its chip label and color class:
 * - Wicket      -> red
 * - Six (6)     -> green
 * - Four (4)    -> blue
 * - Wide/NoBall -> orange
 * - Dot (0)     -> grey
 * - 1/2/3/Bye   -> clean neutral slate
 */
export function getBallChipMeta(ball: BallEvent): BallChipMeta {
  if (ball.isWicket) {
    return {
      label: 'W',
      ariaLabel: `Wicket (${ball.wicketType ?? 'out'})`,
      className: 'bg-rose-600 text-white border border-rose-700/20',
      category: 'wicket',
    };
  }

  if (ball.extras === 'wide') {
    return {
      label: 'WD',
      ariaLabel: `Wide ball, ${ball.totalRuns} extra run`,
      className: 'bg-orange-500 text-white border border-orange-600/20',
      category: 'extra',
    };
  }

  if (ball.extras === 'no-ball') {
    const label = ball.runs > 0 ? `NB+${ball.runs}` : 'NB';
    return {
      label,
      ariaLabel: `No ball, ${ball.totalRuns} total runs`,
      className: 'bg-orange-500 text-white border border-orange-600/20',
      category: 'extra',
    };
  }

  if (ball.runs === 6) {
    return {
      label: '6',
      ariaLabel: 'Six runs',
      className: 'bg-emerald-600 text-white border border-emerald-700/20',
      category: 'boundary',
    };
  }

  if (ball.runs === 4) {
    return {
      label: '4',
      ariaLabel: 'Four runs',
      className: 'bg-blue-600 text-white border border-blue-700/20',
      category: 'boundary',
    };
  }

  if (ball.extras === 'bye') {
    return {
      label: `${ball.extraRuns}B`,
      ariaLabel: `${ball.extraRuns} bye run${ball.extraRuns === 1 ? '' : 's'}`,
      className: 'bg-amber-100 text-amber-900 border border-amber-200',
      category: 'extra',
    };
  }

  if (ball.totalRuns === 0) {
    return {
      label: '•',
      ariaLabel: 'Dot ball',
      className: 'bg-slate-200 text-slate-600 border border-slate-300/70',
      category: 'regular',
    };
  }

  return {
    label: String(ball.runs),
    ariaLabel: `${ball.runs} run${ball.runs === 1 ? '' : 's'}`,
    className: 'bg-slate-100 text-slate-800 border border-slate-200',
    category: 'regular',
  };
}
