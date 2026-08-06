import { describe, expect, it } from 'vitest';
import { alignmentOf, graphLabel, parseProfile, terms } from '@/common/taste';

const PROFILE = `# Profile

## Who I am
Backend engineer working on data infrastructure. Currently rebuilding an ingest
pipeline and hiring for a small platform team.

## Interests
- Storage engines, query planners, and migration war stories
- Distributed systems correctness: consensus, partition testing, formal methods
- Concrete numbers from real production rollouts

## Anti-interests
- Recruiter-voice hiring announcements
- "Agree?" engagement bait and comment-farming
- Conference photo dumps with no content
`;

describe('parseProfile', () => {
  it('reads the three sections a bootstrapped profile actually has', () => {
    const taste = parseProfile(PROFILE);
    expect(taste.interests).toHaveLength(3);
    expect(taste.antiInterests).toHaveLength(3);
    expect(taste.identity).toBe('Backend engineer working on data infrastructure.');
    expect(taste.hasOpinion).toBe(true);
  });

  it('does not file "Anti-interests" under interests', () => {
    // Both headings contain the word "interest", so heading order matters.
    const taste = parseProfile(PROFILE);
    expect(taste.interests.join(' ')).not.toMatch(/recruiter/i);
    expect(taste.antiInterests.join(' ')).toMatch(/recruiter/i);
  });

  it('has no opinion about an empty profile, rather than a wrong one', () => {
    for (const md of ['', '   \n\n', '# Profile\n']) {
      const taste = parseProfile(md);
      expect(taste.hasOpinion).toBe(false);
      expect(alignmentOf('anything at all', taste)).toBe('neutral');
    }
  });

  it('still finds bullets in a profile with no headings', () => {
    const taste = parseProfile('I like:\n- Rust compilers\n- Database internals\n');
    expect(taste.interests).toEqual(['Rust compilers', 'Database internals']);
    expect(taste.hasOpinion).toBe(true);
  });

  it('accepts the headings a human would actually type', () => {
    const taste = parseProfile(
      '## About me\nStaff SRE.\n\n## What I care about\n- Incident review\n\n## Things I avoid\n- Webinars\n',
    );
    expect(taste.identity).toBe('Staff SRE.');
    expect(taste.interests).toEqual(['Incident review']);
    expect(taste.antiInterests).toEqual(['Webinars']);
  });

  it('drops a term claimed by both sides instead of picking a winner', () => {
    const taste = parseProfile(
      '## Interests\n- Hiring for platform teams\n\n## Anti-interests\n- Hiring announcements\n',
    );
    expect(taste.interestTerms.has('hiring')).toBe(false);
    expect(taste.antiTerms.has('hiring')).toBe(false);
    // The unambiguous words on each side survive.
    expect(taste.interestTerms.has('platform')).toBe(true);
    expect(taste.antiTerms.has('announcement')).toBe(true);
  });

  it('strips markdown emphasis out of bullets', () => {
    const taste = parseProfile('## Interests\n- **Storage engines** and `query planners`\n');
    expect(taste.interests).toEqual(['Storage engines and query planners']);
  });
});

describe('terms', () => {
  it('drops stopwords and keeps topic words', () => {
    const found = terms('The things I like about this post');
    expect([...found]).toEqual([]);
  });

  it('stems plurals so a bucket label matches an interest bullet', () => {
    expect([...terms('migrations')]).toEqual([...terms('migration')]);
    expect([...terms('query planners')]).toEqual([...terms('query planner')]);
  });

  it('keeps technology names that would not survive a naive filter', () => {
    const found = terms('C++ and C# on k8s');
    expect(found.has('c++')).toBe(true);
    expect(found.has('c#')).toBe(true);
    expect(found.has('k8s')).toBe(true);
  });
});

describe('alignmentOf', () => {
  const taste = parseProfile(PROFILE);

  it('recognises a bucket the profile asked for', () => {
    expect(alignmentOf('Data infrastructure — storage engines and migrations', taste)).toBe(
      'interest',
    );
    expect(alignmentOf('Distributed systems: consensus and partition testing', taste)).toBe(
      'interest',
    );
  });

  it('recognises a bucket the profile asked for less of', () => {
    expect(alignmentOf('Engagement bait', taste)).toBe('anti');
    expect(alignmentOf('Hiring announcements from recruiters', taste)).toBe('anti');
  });

  it('says nothing about a topic the profile never mentions', () => {
    expect(alignmentOf('Formula One aerodynamics', taste)).toBe('neutral');
  });

  it('lets a named anti-interest outrank an incidental topic match', () => {
    // "engagement bait about migrations" mentions a liked word, but the profile
    // called the bait out by name and that is the deliberate signal.
    expect(alignmentOf('Engagement bait dressed up as a migration story', taste)).toBe('anti');
  });
});

describe('graphLabel', () => {
  it('names the graph after the leading phrase of each interest', () => {
    const { title, subtitle } = graphLabel(parseProfile(PROFILE));
    expect(title).toBe('Storage engines · Distributed systems correctness · Concrete numbers');
    expect(subtitle).toBe('Backend engineer working on data infrastructure.');
  });

  it('falls back to something true rather than something invented', () => {
    const { title, subtitle } = graphLabel(parseProfile(''));
    expect(title).toBe('Everything you have read');
    expect(subtitle).toBe('');
  });
});
