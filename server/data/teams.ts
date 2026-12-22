import type { TeamInfo } from '../types.ts';

/**
 * Static T20 squads for the always-live demo fixture (India vs Australia).
 * Bowlers are listed in the order they can be rotated into the attack.
 */
export const INDIA: TeamInfo = {
  code: 'IND',
  name: 'India',
  players: [
    'Rohit Sharma',
    'Shubman Gill',
    'Virat Kohli',
    'Suryakumar Yadav',
    'Rishabh Pant',
    'Hardik Pandya',
    'Ravindra Jadeja',
    'Axar Patel',
    'Kuldeep Yadav',
    'Jasprit Bumrah',
    'Arshdeep Singh',
  ],
  bowlers: [
    'Jasprit Bumrah',
    'Arshdeep Singh',
    'Hardik Pandya',
    'Kuldeep Yadav',
    'Axar Patel',
    'Ravindra Jadeja',
  ],
};

export const AUSTRALIA: TeamInfo = {
  code: 'AUS',
  name: 'Australia',
  players: [
    'Travis Head',
    'Mitchell Marsh',
    'Steve Smith',
    'Glenn Maxwell',
    'Marcus Stoinis',
    'Josh Inglis',
    'Tim David',
    'Pat Cummins',
    'Mitchell Starc',
    'Adam Zampa',
    'Josh Hazlewood',
  ],
  bowlers: [
    'Mitchell Starc',
    'Josh Hazlewood',
    'Pat Cummins',
    'Adam Zampa',
    'Glenn Maxwell',
    'Marcus Stoinis',
  ],
};

export const DEMO_VENUE = 'Melbourne Cricket Ground';
