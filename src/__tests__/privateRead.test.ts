import { describe, expect, it } from 'vitest';
import {
  extractPrivateRecords,
  joinPrivateKeepingProfile,
  keepUnwritablePrivate,
  privateKindsFor
} from '../lib/privateRecords';
import { normalizeClubState } from '../lib/storage';
import { AppState, Player } from '../types';

// F3.5 — the private copies become what the app shows. Fictitious data, only for this test.
const base = normalizeClubState({
  activeTeamId: 'eq1',
  teams: [
    {
      id: 'eq1',
      clubName: 'Clube Exemplo',
      category: 'Sub-13',
      season: '2026/2027',
      roster: [
        {
          id: 'p1',
          name: 'Atleta Um',
          number: 7,
          positions: 'Médio',
          birthDate: null,
          active: true,
          phone: '910000000',
          statusNote: 'entorse',
          coachNotes: 'nota antiga',
          individualGoals: [{ id: 'g1', text: 'Passe', createdAt: '2026-09-10' }]
        },
        { id: 'p2', name: 'Atleta Dois', number: 8, positions: '', birthDate: null, active: true, phone: '930000000' }
      ],
      matches: [{ id: 'm1', date: '2026-10-05', opponent: 'Adversário', goals: [], ratings: { p1: 4 } }]
    }
  ]
} as never) as AppState;

const playerOf = (s: AppState, id: string) => (s.teams || [])[0].roster!.find((p) => p.id === id)!;
const withPlayer = (s: AppState, id: string, change: (p: Player) => Player): AppState => {
  const roster = (s.teams || [])[0].roster!.map((p) => (p.id === id ? change(p) : p));
  return { ...s, roster, teams: [{ ...(s.teams || [])[0], roster }] };
};
const as = (orgRole: string) => ({ orgId: 'clube', orgRole });

describe('F3.5 — ler os dados privados da cópia separada', () => {
  it('takes each kind from its private record and keeps the profile where no record exists yet', () => {
    const records = extractPrivateRecords(base);
    // The private copy of p1's notes is newer than the profile; p2 has no contacts copy yet
    records.set('pnotes__eq1__p1', { ...records.get('pnotes__eq1__p1')!, data: { id: 'p1', coachNotes: 'nota nova' } });
    records.delete('pcontact__eq1__p2');
    const joined = joinPrivateKeepingProfile(base, records);
    expect(playerOf(joined, 'p1').coachNotes).toBe('nota nova');
    expect(playerOf(joined, 'p1').phone).toBe('910000000');
    expect(playerOf(joined, 'p2').phone).toBe('930000000'); // kept from the profile, never shown empty
    expect(joined.roster!.find((p) => p.id === 'p1')!.coachNotes).toBe('nota nova'); // the active team too
  });

  it('changes nothing when there are no private records', () => {
    expect(joinPrivateKeepingProfile(base, new Map())).toBe(base);
  });

  it('undoes a change to a kind the role does not write, and keeps the rest of the change', () => {
    // The coordinator writes evaluations and goals, not contacts nor notes (D1–D8)
    const next = withPlayer(base, 'p1', (p) => ({
      ...p,
      phone: '999999999',
      coachNotes: 'mudada',
      individualGoals: [],
      name: 'Atleta Um Silva'
    }));
    const kept = keepUnwritablePrivate(base, next, privateKindsFor(as('coordenador')));
    expect(kept.blocked).toEqual(['pcontact', 'pnotes']);
    const p1 = playerOf(kept.state, 'p1');
    expect(p1.phone).toBe('910000000');
    expect(p1.coachNotes).toBe('nota antiga');
    expect(p1.individualGoals).toEqual([]); // goals: the coordinator writes them
    expect(p1.name).toBe('Atleta Um Silva'); // not private: kept
    expect(kept.state.roster!.find((p) => p.id === 'p1')!.phone).toBe('910000000');
  });

  it('lets a coach change everything', () => {
    const next = withPlayer(base, 'p1', (p) => ({ ...p, phone: '999999999', coachNotes: 'mudada' }));
    const kept = keepUnwritablePrivate(base, next, privateKindsFor(as('treinador')));
    expect(kept.blocked).toEqual([]);
    expect(kept.state).toBe(next);
  });

  it("undoes the game ratings for the owner, who does not write them, and a new athlete's private fields", () => {
    const team = (base.teams || [])[0];
    const matches = team.matches!.map((m) => ({ ...m, ratings: { p1: 5 } }));
    const roster = [
      ...team.roster!,
      { id: 'p3', name: 'Novo', number: 9, positions: '', birthDate: null, active: true, coachNotes: 'x' }
    ];
    const next = { ...base, roster, matches, teams: [{ ...team, roster, matches }] } as AppState;
    const kept = keepUnwritablePrivate(base, next, privateKindsFor(as('owner')));
    expect(kept.blocked).toEqual(['pnotes', 'mratings']);
    expect((kept.state.teams || [])[0].matches![0].ratings).toEqual({ p1: 4 });
    expect(playerOf(kept.state, 'p3').coachNotes).toBeUndefined();
    expect(playerOf(kept.state, 'p3').name).toBe('Novo'); // the athlete is added, without the notes
  });
});
