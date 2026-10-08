/**
 * Shared pieces of the choice rows (computer types, plans): pip meters for a glance at
 * the trade-off, and the brief the chosen row opens onto. Styles live in choice.css.
 */

/** Three pips per trait. */
const PIP_SLOTS = ["first", "second", "third"] as const;

export type ChoiceTrait = { label: string; level: number };

export type ChoiceBriefContent = { bestFor: string; pros: string[]; cons: string[] };

/** Trait rows with pips; screen readers hear "n of 3." after each label. */
export function ChoiceTraits({ id, traits }: { id: string; traits: ChoiceTrait[] }) {
  return (
    <span className="choice-traits" id={id}>
      {traits.map((trait) => (
        <span className="choice-trait" key={trait.label}>
          <span>{trait.label}</span>
          <span className="choice-pips" aria-hidden="true">
            {PIP_SLOTS.map((slot, pip) => (
              <i key={slot} data-on={pip < trait.level || undefined} />
            ))}
          </span>
          <span className="choice-spoken">
            {trait.level} of {PIP_SLOTS.length}.
          </span>
        </span>
      ))}
    </span>
  );
}

/** What the chosen option is good for, and what it costs you. */
export function ChoiceBrief({ id, brief }: { id: string; brief: ChoiceBriefContent }) {
  return (
    <div id={id} className="choice-brief">
      <p className="choice-brief-best">{brief.bestFor}</p>
      <div className="choice-brief-columns">
        <div>
          <p className="choice-brief-label" id={`${id}-pros`}>
            Why pick it
          </p>
          <ul className="choice-brief-pros" aria-labelledby={`${id}-pros`}>
            {brief.pros.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
        <div>
          <p className="choice-brief-label" id={`${id}-cons`}>
            Trade-offs
          </p>
          <ul className="choice-brief-cons" aria-labelledby={`${id}-cons`}>
            {brief.cons.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
