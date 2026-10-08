const CAPABILITIES = [
  {
    label: "Conversations",
    description: "Work through a task together.",
    icon: "M20 14a3 3 0 0 1-3 3H9l-5 4V6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v8Z",
  },
  {
    label: "Computers",
    description: "Follow along and take control.",
    icon: "M3 4h18v13H3zM9 21h6m-3-4v4",
  },
  {
    label: "Spaces",
    description: "Keep pages across your bots.",
    icon: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  },
  {
    label: "Schedules",
    description: "Set up recurring tasks.",
    icon: "M8 3v4m8-4v4M4 10h16M4 5h16v16H4zM8 14h3m2 3h3",
  },
] as const;

/** A compact introduction after the workspace's primary setup action. */
export function SetupCapabilities() {
  return (
    <section className="setup-capabilities" aria-label="Inside your workspace">
      {CAPABILITIES.map(({ label, description, icon }) => (
        <article className="setup-capability" key={label}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d={icon} />
          </svg>
          <div>
            <h2>{label}</h2>
            <p>{description}</p>
          </div>
        </article>
      ))}
    </section>
  );
}
