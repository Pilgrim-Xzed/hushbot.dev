import type { CreateBotInput } from "@hush/contracts";
import { findPlan } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { CreateBot } from "./screens/CreateBot";

/** A plan with every computer type, for tests about the choices themselves. */
const EVERY_COMPUTER = findPlan("top_secret");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  cleanup();
});

function openOptions() {
  const toggle = screen.getByRole("button", { name: "More options" });
  if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);
}

/** Names the bot and opens the optional computer choices without submitting. */
function nameAndOpenOptions(name: string) {
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: name } });
  openOptions();
}

test("the short form focuses the name and keeps optional choices out of the initial flow", () => {
  const onCreate = vi.fn(async (_input: CreateBotInput) => {});
  render(
    <CreateBot
      cloud="none"
      container="none"
      plan={EVERY_COMPUTER}
      onCreate={onCreate}
      onCancel={() => {}}
    />,
  );
  const title = screen.getByLabelText<HTMLInputElement>("Name");
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Create bot" });
  const characters = within(screen.getByRole("group", { name: "Character" }));
  expect(document.activeElement).toBe(title);
  expect(characters.getAllByRole("radio")).toHaveLength(4);
  for (const name of ["Hush", "Lens", "Scout", "Patch"])
    expect(characters.getByRole("radio", { name })).toBeTruthy();
  expect(characters.getByRole<HTMLInputElement>("radio", { name: "Hush" }).checked).toBe(true);
  expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Who it is" })).toBeNull();
  expect(screen.queryByRole("group", { name: "Computer type" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: /^Description/ })).toBeNull();
  expect(submit.disabled).toBe(true);
  fireEvent.change(title, { target: { value: "   " } });
  fireEvent.submit(title.form as HTMLFormElement);
  expect(onCreate).not.toHaveBeenCalled();
  nameAndOpenOptions("Field notes");
  const computers = within(screen.getByRole("group", { name: "Computer type" }));
  expect(computers.getAllByRole("radio")).toHaveLength(3);
  expect(computers.getByRole<HTMLInputElement>("radio", { name: "Local container" }).checked).toBe(
    true,
  );
  expect(submit.disabled).toBe(false);
  expect(onCreate).not.toHaveBeenCalled();
});

test("bot creation submits the chosen identity once and preserves the draft after failure", async () => {
  let rejectCreate: (error: Error) => void = () => {};
  const onCreate = vi
    .fn<(input: CreateBotInput) => Promise<void>>()
    .mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectCreate = reject;
        }),
    )
    .mockResolvedValue(undefined);
  render(
    <CreateBot
      cloud="none"
      container="none"
      plan={EVERY_COMPUTER}
      onCreate={onCreate}
      onCancel={() => {}}
    />,
  );
  const title = screen.getByLabelText<HTMLInputElement>("Name");
  openOptions();
  const description = screen.getByLabelText<HTMLTextAreaElement>(/^Description/);
  const scout = screen.getByRole<HTMLInputElement>("radio", { name: "Scout" });
  const form = title.form;
  if (!form) throw new Error("The bot title must belong to a form.");

  fireEvent.change(description, { target: { value: "  Keeps research together.  " } });
  fireEvent.click(scout);
  nameAndOpenOptions("  Field notes  ");
  const computer = screen.getByRole<HTMLInputElement>("radio", { name: "Local container" });
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Create bot" });
  fireEvent.click(computer);
  expect(
    within(screen.getByRole("region", { name: "Bot preview" }))
      .getByRole("img", { name: "Scout, Local container character preview" })
      .getAttribute("src"),
  ).toBe("/assets/bots/scout-open.png");
  fireEvent.submit(form);
  fireEvent.submit(form);

  const expectedInput = {
    name: "Field notes",
    description: "Keeps research together.",
    character: "scout",
    computerType: "container",
  };
  expect(onCreate).toHaveBeenCalledExactlyOnceWith(expectedInput);
  expect(submit.disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Back" }).disabled).toBe(true);
  expect(title.readOnly).toBe(true);
  expect(description.readOnly).toBe(true);

  await act(async () => {
    rejectCreate(new Error("Offline create failure"));
  });

  expect(screen.getByRole("alert").textContent).toMatch(/try again/i);
  expect(title.value.trim()).toBe(expectedInput.name);
  expect(description.value.trim()).toBe(expectedInput.description);
  expect(scout.checked).toBe(true);
  expect(computer.checked).toBe(true);
  expect(submit.disabled).toBe(false);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Back" }).disabled).toBe(false);
  expect(title.readOnly).toBe(false);
  expect(description.readOnly).toBe(false);

  await act(async () => {
    fireEvent.submit(form);
  });

  expect(onCreate).toHaveBeenCalledTimes(2);
  expect(onCreate).toHaveBeenLastCalledWith(expectedInput);
  expect(screen.queryByRole("alert")).toBeNull();
});

/** Opens the chosen computer's full brief, beyond the always-visible trade-offs. */
function briefOf(computers: HTMLElement): HTMLElement {
  const brief = document.getElementById(computers.getAttribute("aria-describedby") ?? "");
  if (!brief) throw new Error("The computer group must describe itself with a brief.");
  const details = brief.closest("details");
  const summary = details?.querySelector("summary");
  if (details && !details.open && summary) fireEvent.click(summary);
  return brief;
}

test("computer privacy trade-offs remain visible while full details open on demand", () => {
  const { container } = render(
    <CreateBot
      cloud="e2b"
      container="docker"
      plan={EVERY_COMPUTER}
      onCreate={async () => {}}
      onCancel={() => {}}
    />,
  );
  nameAndOpenOptions("Field notes");
  const computers = screen.getByRole("group", { name: "Computer type" });
  fireEvent.click(within(computers).getByRole("radio", { name: "Confidential" }));
  const details = container.querySelector("details");
  if (!details) throw new Error("Computer details must be available.");
  const caution = container.querySelector(".computer-briefing-caution");
  expect(details.open).toBe(false);
  expect(caution?.textContent).toBe("The cloud provider can see what its computer does.");
  expect(caution?.closest("details")).toBeNull();

  fireEvent.click(within(computers).getByRole("radio", { name: "Cloud" }));
  expect(details.open).toBe(false);
  expect(caution?.textContent).toBe("The cloud provider can see what the bot does.");
  const brief = briefOf(computers);
  expect(details.open).toBe(true);
  expect(
    within(brief).getByText("Shares files and sign-ins with all your cloud bots."),
  ).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "More options" }));
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Hush" }).checked).toBe(true);
  openOptions();
  expect(within(computers).getByRole<HTMLInputElement>("radio", { name: "Cloud" }).checked).toBe(
    true,
  );
});

test("the brief spells out the chosen computer's strengths and trade-offs", async () => {
  const onCreate = vi.fn(async (_input: CreateBotInput) => {});
  render(
    <CreateBot
      cloud="e2b"
      container="none"
      plan={EVERY_COMPUTER}
      onCreate={onCreate}
      onCancel={() => {}}
    />,
  );
  const title = screen.getByLabelText<HTMLInputElement>("Name");
  const form = title.form;
  if (!form) throw new Error("The bot name must belong to a form.");
  nameAndOpenOptions("Field notes");
  const computers = screen.getByRole("group", { name: "Computer type" });
  fireEvent.click(within(computers).getByRole("radio", { name: "Confidential" }));

  const brief = () => within(briefOf(computers));
  expect(brief().getByText("Best for conversations you want kept private.")).toBeTruthy();
  // A Confidential bot runs on a private model, with a cloud computer of its own.
  expect(
    within(brief().getByRole("list", { name: "Why pick it" }))
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([
    "Its model runs privately, inside hardware enclaves.",
    "A cloud computer of its own, shared with no other bot.",
    "Pauses and picks up where it left off.",
  ]);
  expect(brief().queryByText(/sign-ins (with|for) all your/)).toBeNull();
  expect(
    within(brief().getByRole("list", { name: "Trade-offs" }))
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["The cloud provider can see what its computer does."]);

  fireEvent.click(within(computers).getByRole("radio", { name: "Cloud" }));

  expect(brief().getByText("Best for everyday tasks that should start right away.")).toBeTruthy();
  expect(brief().getByText("The cloud provider can see what the bot does.")).toBeTruthy();
  expect(brief().queryByText("The cloud provider can see what its computer does.")).toBeNull();

  await act(async () => {
    fireEvent.submit(form);
  });

  expect(onCreate).toHaveBeenCalledExactlyOnceWith({
    name: "Field notes",
    description: "",
    character: "hush",
    computerType: "cloud",
  });
});

test("each computer card names who it suits and carries its trade-off pips", () => {
  render(
    <CreateBot
      cloud="daytona"
      container="docker"
      plan={EVERY_COMPUTER}
      onCreate={async () => {}}
      onCancel={() => {}}
    />,
  );
  nameAndOpenOptions("Field notes");
  const computers = within(screen.getByRole("group", { name: "Computer type" }));
  const traitsOf = (name: string) =>
    document.getElementById(
      computers.getByRole("radio", { name }).getAttribute("aria-describedby") ?? "",
    )?.textContent ?? "";

  expect(computers.getByText("For private conversations")).toBeTruthy();
  expect(computers.getByText("For quick everyday tasks")).toBeTruthy();
  expect(computers.getByText("For work that stays here")).toBeTruthy();
  expect(traitsOf("Confidential")).toBe("Private3 of 3.Quick start3 of 3.Keeps files3 of 3.");
  expect(traitsOf("Cloud")).toBe("Private1 of 3.Quick start3 of 3.Keeps files3 of 3.");
  expect(traitsOf("Local container")).toBe("Private2 of 3.Quick start3 of 3.Keeps files3 of 3.");
});

test("the Cloud brief follows the backend this server uses", () => {
  const onCreate = vi.fn(async (_input: CreateBotInput) => {});
  const { rerender } = render(
    <CreateBot
      cloud="none"
      container="none"
      plan={EVERY_COMPUTER}
      onCreate={onCreate}
      onCancel={() => {}}
    />,
  );
  nameAndOpenOptions("Field notes");
  const computers = screen.getByRole("group", { name: "Computer type" });
  fireEvent.click(within(computers).getByRole("radio", { name: "Cloud" }));
  const pros = () =>
    within(within(briefOf(computers)).getByRole("list", { name: "Why pick it" }))
      .getAllByRole("listitem")
      .map((item) => item.textContent);

  expect(pros()).toEqual(["Ready in seconds."]);
  // Without a cloud backend a Confidential bot has no computer to claim.
  fireEvent.click(within(computers).getByRole("radio", { name: "Confidential" }));
  expect(pros()).toEqual(["Its model runs privately, inside hardware enclaves."]);
  fireEvent.click(within(computers).getByRole("radio", { name: "Cloud" }));

  rerender(
    <CreateBot
      cloud="e2b"
      container="none"
      plan={EVERY_COMPUTER}
      onCreate={onCreate}
      onCancel={() => {}}
    />,
  );
  // An owner's Cloud bots share one computer, so its files and sign-ins serve them all.
  expect(pros()).toEqual([
    "Ready in seconds.",
    "Pauses and picks up where it left off.",
    "Shares files and sign-ins with all your cloud bots.",
  ]);

  rerender(
    <CreateBot
      cloud="daytona"
      container="none"
      plan={EVERY_COMPUTER}
      onCreate={onCreate}
      onCancel={() => {}}
    />,
  );
  expect(pros()).toEqual([
    "Ready in seconds.",
    "Keeps its files between sessions.",
    "Shares files and sign-ins with all your cloud bots.",
  ]);

  fireEvent.click(within(computers).getByRole("radio", { name: "Local container" }));
  expect(within(briefOf(computers)).getByText("Stops when this machine sleeps.")).toBeTruthy();
});

test("the Local container brief follows the runtime this server uses", () => {
  const onCreate = vi.fn(async (_input: CreateBotInput) => {});
  const { rerender } = render(
    <CreateBot
      cloud="e2b"
      container="none"
      plan={EVERY_COMPUTER}
      onCreate={onCreate}
      onCancel={() => {}}
    />,
  );
  nameAndOpenOptions("Field notes");
  const computers = screen.getByRole("group", { name: "Computer type" });
  fireEvent.click(within(computers).getByRole("radio", { name: "Local container" }));
  const pros = () =>
    within(within(briefOf(computers)).getByRole("list", { name: "Why pick it" }))
      .getAllByRole("listitem")
      .map((item) => item.textContent);

  expect(pros()).toEqual([
    "Runs on this machine, not a cloud provider’s.",
    "Isolated from everything else on this machine.",
  ]);

  rerender(
    <CreateBot
      cloud="e2b"
      container="docker"
      plan={EVERY_COMPUTER}
      onCreate={onCreate}
      onCancel={() => {}}
    />,
  );
  // One container per owner: every Local container bot shares its files and sign-ins.
  expect(pros()).toEqual([
    "Runs on this machine, not a cloud provider’s.",
    "Isolated in a container.",
    "Keeps files and sign-ins for all your local bots.",
  ]);

  rerender(
    <CreateBot
      cloud="e2b"
      container="microsandbox"
      plan={EVERY_COMPUTER}
      onCreate={onCreate}
      onCancel={() => {}}
    />,
  );
  expect(pros()).toContain("Hardware-isolated in a VM.");

  fireEvent.click(within(computers).getByRole("radio", { name: "Cloud" }));
  expect(pros()).toEqual([
    "Ready in seconds.",
    "Pauses and picks up where it left off.",
    "Shares files and sign-ins with all your cloud bots.",
  ]);
});

test("cancelling bot creation does not submit the draft", () => {
  const onCreate = vi.fn(async (_input: CreateBotInput) => {});
  const onCancel = vi.fn();
  render(
    <CreateBot
      cloud="none"
      container="none"
      plan={EVERY_COMPUTER}
      onCreate={onCreate}
      onCancel={onCancel}
    />,
  );
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Unfinished bot" } });

  fireEvent.click(screen.getByRole("button", { name: "Back" }));

  expect(onCancel).toHaveBeenCalledOnce();
  expect(onCreate).not.toHaveBeenCalled();
});

test("setup keeps only brand, back, and theme controls for every bot creation flow", () => {
  const props = {
    cloud: "none",
    container: "none",
    onCreate: async () => {},
    onCancel: () => {},
  } as const;
  const { rerender } = render(<CreateBot {...props} />);
  expect(screen.queryByRole("navigation", { name: "Setup progress" })).toBeNull();

  rerender(<CreateBot {...props} onboarding />);
  expect(screen.queryByRole("navigation", { name: "Setup progress" })).toBeNull();
  expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Switch color theme" })).toBeTruthy();
});

test("the companion preview reflects the draft while optional choices open and close", () => {
  render(
    <CreateBot
      cloud="none"
      container="none"
      plan={EVERY_COMPUTER}
      onCreate={async () => {}}
      onCancel={() => {}}
    />,
  );
  openOptions();
  fireEvent.change(screen.getByLabelText(/^Description/), {
    target: { value: "Keeps useful field notes." },
  });
  fireEvent.click(screen.getByRole("radio", { name: "Scout" }));
  nameAndOpenOptions("Field notes");
  const preview = within(screen.getByRole("region", { name: "Bot preview" }));
  expect(preview.getByText("Field notes")).toBeTruthy();
  expect(screen.getByRole("group", { name: "Character" })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Cloud" }));
  fireEvent.click(screen.getByRole("button", { name: "More options" }));

  expect(preview.getByText("Field notes")).toBeTruthy();
  expect(preview.getByRole("img", { name: "Scout, Cloud character preview" })).toBeTruthy();
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Field notes");
  expect((screen.getByLabelText(/^Description/) as HTMLTextAreaElement).value).toBe(
    "Keeps useful field notes.",
  );
});

test("without a plan, all computers are locked and a draft cannot create a bot", async () => {
  const onCreate = vi.fn(async (_input: CreateBotInput) => {});
  render(
    <CreateBot
      cloud="e2b"
      container="docker"
      plan={null}
      onCreate={onCreate}
      onCancel={() => {}}
    />,
  );
  nameAndOpenOptions("Field notes");
  const computers = within(screen.getByRole("group", { name: "Computer type" }));
  const confidential = computers.getByRole<HTMLInputElement>("radio", { name: /^Confidential/ });
  const cloud = computers.getByRole<HTMLInputElement>("radio", { name: /^Cloud/ });
  const container = computers.getByRole<HTMLInputElement>("radio", { name: /^Local container/ });

  expect(confidential.disabled).toBe(true);
  expect(cloud.disabled).toBe(true);
  expect(container.disabled).toBe(true);
  expect(container.checked).toBe(true);
  expect(computers.getByText("Included with Classified")).toBeTruthy();
  expect(computers.getAllByText("Included with Restricted")).toHaveLength(2);

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Create bot" }));
  });
  expect(onCreate).not.toHaveBeenCalled();
  expect(screen.getByText("Subscribe to create bots.")).toBeTruthy();
});

test("computer types outside the plan are disabled, name the plan that has them, and fall back", async () => {
  const onCreate = vi.fn(async (_input: CreateBotInput) => {});
  const { rerender } = render(
    <CreateBot
      cloud="e2b"
      container="docker"
      plan={findPlan("restricted")}
      onCreate={onCreate}
      onCancel={() => {}}
    />,
  );
  nameAndOpenOptions("Field notes");
  const computers = within(screen.getByRole("group", { name: "Computer type" }));
  const confidential = computers.getByRole<HTMLInputElement>("radio", { name: /^Confidential/ });
  const container = computers.getByRole<HTMLInputElement>("radio", { name: /^Local container/ });
  const cloud = computers.getByRole<HTMLInputElement>("radio", { name: "Cloud" });

  expect(confidential.disabled).toBe(true);
  // Restricted includes both Cloud and Local container.
  expect(container.disabled).toBe(false);
  expect(cloud.disabled).toBe(false);
  // The default remains local until the owner chooses another computer.
  expect(container.checked).toBe(true);
  fireEvent.click(cloud);
  expect(computers.getAllByText("Included with Classified")).toHaveLength(1);

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Create bot" }));
  });
  expect(onCreate).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ computerType: "cloud" }),
  );

  // A plan upgrade opens every tile while preserving the explicit Cloud choice.
  rerender(
    <CreateBot
      cloud="e2b"
      container="docker"
      plan={findPlan("classified")}
      onCreate={onCreate}
      onCancel={() => {}}
    />,
  );
  expect(screen.queryByText(/^Included with/)).toBeNull();
  expect(
    within(screen.getByRole("group", { name: "Computer type" })).getByRole<HTMLInputElement>(
      "radio",
      { name: "Cloud" },
    ).checked,
  ).toBe(true);
});

test("a full plan says how many bots it holds and leads to the plans", async () => {
  const onPlans = vi.fn();
  const onCreate = vi
    .fn<(input: CreateBotInput) => Promise<void>>()
    .mockRejectedValueOnce(
      new ORPCError("SUBSCRIPTION_REQUIRED", { status: 402, data: { reason: "bot_limit" } }),
    )
    .mockRejectedValueOnce(new Error("Offline create failure"));
  render(
    <CreateBot
      cloud="none"
      container="none"
      plan={findPlan("classified")}
      onCreate={onCreate}
      onCancel={() => {}}
      onPlans={onPlans}
    />,
  );
  nameAndOpenOptions("Sixth bot");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Create bot" }));
  });

  expect(screen.getByText("Your plan holds 5 bots.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "See plans" }));
  expect(onPlans).toHaveBeenCalledOnce();

  // Any other failure keeps the usual recovery line.
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Create bot" }));
  });
  expect(screen.getByRole("alert").textContent).toBe("Couldn’t create your bot. Try again.");
  expect(screen.queryByRole("button", { name: "See plans" })).toBeNull();
});

test("a plan that ran out names the plan for the refused computer and leads to the plans", async () => {
  const onPlans = vi.fn();
  const onCreate = vi
    .fn<(input: CreateBotInput) => Promise<void>>()
    .mockRejectedValueOnce(
      new ORPCError("SUBSCRIPTION_REQUIRED", { status: 402, data: { reason: "expired" } }),
    );
  render(
    <CreateBot
      cloud="none"
      container="none"
      plan={findPlan("classified")}
      onCreate={onCreate}
      onCancel={() => {}}
      onPlans={onPlans}
    />,
  );
  nameAndOpenOptions("Scout");
  fireEvent.click(screen.getByRole("radio", { name: "Confidential" }));
  fireEvent.click(screen.getByRole("button", { name: "More options" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Create bot" }));
  });

  expect(screen.getByRole("button", { name: "More options" }).getAttribute("aria-expanded")).toBe(
    "true",
  );
  expect(screen.getByRole("alert").textContent).toBe(
    "Confidential is included with Classified.See plans",
  );
  fireEvent.click(screen.getByRole("button", { name: "See plans" }));
  expect(onPlans).toHaveBeenCalledOnce();
});

test("after a plan refusal, the refused computer stays chosen until another is picked", async () => {
  const onCreate = vi
    .fn<(input: CreateBotInput) => Promise<void>>()
    .mockRejectedValueOnce(
      new ORPCError("SUBSCRIPTION_REQUIRED", { status: 402, data: { reason: "expired" } }),
    )
    .mockResolvedValue(undefined);
  const props = {
    cloud: "e2b",
    container: "docker",
    onCreate,
    onCancel: () => {},
    onPlans: () => {},
  } as const;
  const { rerender } = render(<CreateBot {...props} plan={findPlan("classified")} />);
  nameAndOpenOptions("Scout");
  fireEvent.click(screen.getByRole("radio", { name: "Confidential" }));
  fireEvent.click(screen.getByRole("button", { name: "More options" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Create bot" }));
  });
  expect(onCreate).toHaveBeenLastCalledWith(
    expect.objectContaining({ computerType: "confidential" }),
  );

  // The account is re-read with a lower plan. The refused choice stays chosen but locked;
  // nothing falls back to a computer nobody picked.
  rerender(<CreateBot {...props} plan={findPlan("restricted")} />);
  const computers = within(screen.getByRole("group", { name: "Computer type" }));
  const confidential = computers.getByRole<HTMLInputElement>("radio", { name: /^Confidential/ });
  const container = computers.getByRole<HTMLInputElement>("radio", { name: "Local container" });
  expect(confidential.checked).toBe(true);
  expect(confidential.disabled).toBe(true);
  expect(container.checked).toBe(false);
  expect(screen.getByRole("button", { name: "More options" }).getAttribute("aria-expanded")).toBe(
    "true",
  );
  expect(screen.getByRole("alert").textContent).toBe(
    "Confidential is included with Classified.See plans",
  );
  const create = screen.getByRole<HTMLButtonElement>("button", { name: "Create bot" });
  expect(create.disabled).toBe(true);
  await act(async () => {
    fireEvent.submit(create.form as HTMLFormElement);
  });
  expect(onCreate).toHaveBeenCalledOnce();

  // Picking it outright clears the refusal and creates what was picked.
  fireEvent.click(container);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(create.disabled).toBe(false);
  await act(async () => {
    fireEvent.click(create);
  });
  expect(onCreate).toHaveBeenLastCalledWith(
    expect.objectContaining({ name: "Scout", computerType: "container" }),
  );
});

test("the no-plan form offers plans and keeps the name while creation is blocked", async () => {
  const onCreate = vi.fn(async (_input: CreateBotInput) => {});
  const onPlans = vi.fn();
  render(
    <CreateBot
      cloud="none"
      container="none"
      plan={null}
      onCreate={onCreate}
      onCancel={() => {}}
      onPlans={onPlans}
    />,
  );
  const title = screen.getByRole<HTMLInputElement>("textbox", { name: "Name" });
  fireEvent.change(title, { target: { value: "  Field notes  " } });
  await act(async () => fireEvent.submit(title.form as HTMLFormElement));
  expect(onCreate).not.toHaveBeenCalled();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Create bot" }).disabled).toBe(true);
  expect(title.value).toBe("  Field notes  ");
  expect(screen.getByRole("button", { name: "More options" }).getAttribute("aria-expanded")).toBe(
    "false",
  );
  expect(onPlans).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "See plans" }));
  expect(onPlans).toHaveBeenCalledOnce();
});

test("collapsing options preserves the description and explicit computer choice for submission", async () => {
  const onCreate = vi.fn(async (_input: CreateBotInput) => {});
  render(
    <CreateBot
      cloud="none"
      container="none"
      plan={EVERY_COMPUTER}
      onCreate={onCreate}
      onCancel={() => {}}
    />,
  );
  nameAndOpenOptions("Field notes");
  const description = screen.getByRole<HTMLTextAreaElement>("textbox", { name: /^Description/ });
  fireEvent.change(description, { target: { value: "  Keep the notes.  " } });
  fireEvent.click(screen.getByRole("radio", { name: "Cloud" }));
  const toggle = screen.getByRole("button", { name: "More options" });
  const options = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
  fireEvent.click(toggle);
  expect(options?.hidden).toBe(true);
  expect(options?.hasAttribute("inert")).toBe(true);
  expect(screen.queryByRole("group", { name: "Computer type" })).toBeNull();
  expect(screen.getByRole("textbox", { name: "Name" })).toBeTruthy();
  openOptions();
  expect(screen.getByRole("textbox", { name: /^Description/ })).toBe(description);
  expect(description.value).toBe("  Keep the notes.  ");
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Cloud" }).checked).toBe(true);
  fireEvent.click(toggle);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create bot" })));
  expect(onCreate).toHaveBeenCalledExactlyOnceWith({
    name: "Field notes",
    description: "Keep the notes.",
    character: "hush",
    computerType: "cloud",
  });
});
