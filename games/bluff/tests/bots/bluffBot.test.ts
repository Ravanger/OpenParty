import { type BotOptions, BotPlayer, type BotRoom } from "@openparty/bots";
import { PlayerSchema } from "@openparty/shared/schema";
import { describe, expect, it } from "vitest";
import { BluffBot, bluffBot, bluffKit } from "../../bots/bluffBot.js";
import {
  classifyQuestion,
  DURATION_POOL,
  fakeFor,
  isJoke,
  optionScore,
  PERSON_POOL,
  PLACE_POOL,
  SILLY_WORDS,
  THING_POOL,
} from "../../bots/fakes.js";
import { ACTION, ANSWER_MAX_LENGTH } from "../../src/actionNames.js";
import { META } from "../../src/meta.js";
import { PHASE } from "../../src/phaseNames.js";
import { BluffOption, BluffState, PlayerPrivate } from "../../src/state.js";

const ME = "me-0000001";

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

class FakeRoom implements BotRoom<BluffState> {
  readonly state = new BluffState();
  readonly sent: Array<{ type: string; payload: object }> = [];
  readonly listeners: Array<() => void> = [];
  readonly leavers: Array<() => void> = [];
  left = false;
  reply: () => Promise<unknown> = async () => ({ ok: true });

  onStateChange(callback: () => void): void {
    this.listeners.push(callback);
  }

  onLeave(callback: () => void): void {
    this.leavers.push(callback);
  }

  request(type: string, payload: object): Promise<unknown> {
    this.sent.push({ type, payload });
    return this.reply();
  }

  async leave(): Promise<void> {
    this.left = true;
  }

  changed(): void {
    for (const listener of this.listeners) listener();
  }
}

class Clock {
  readonly queue: Array<{ run: () => void; ms: number; live: boolean }> = [];

  schedule = (run: () => void, ms: number): (() => void) => {
    const entry = { run, ms, live: true };
    this.queue.push(entry);
    return () => {
      entry.live = false;
    };
  };

  flush(): void {
    for (const entry of this.queue.splice(0)) if (entry.live) entry.run();
  }
}

const setup = (options: BotOptions = {}) => {
  const room = new FakeRoom();
  const clock = new Clock();
  const lines: string[] = [];
  const rng = options.rng ?? (() => 0);
  const bot = new BotPlayer(room, ME, "Bot 1", bluffBot({ rng }), {
    rng,
    schedule: clock.schedule,
    log: (line) => lines.push(line),
    ...options,
  });
  return { room, clock, lines, bot };
};

const enter = (room: FakeRoom, phase: string): void => {
  room.state.phase = phase;
  room.changed();
};

const addChoice = (room: FakeRoom, id: string, text: string): void => {
  room.state.choices.push(Object.assign(new BluffOption(), { id, text }));
};

describe("classifyQuestion", () => {
  it("classifies count questions", () => {
    expect(classifyQuestion("How many hearts does an octopus have?")).toBe("count");
    expect(classifyQuestion("How much water does a whale drink?")).toBe("count");
  });

  it("classifies year questions", () => {
    expect(classifyQuestion("What year was the first crewed Moon landing?")).toBe("year");
    expect(classifyQuestion("Which year did the fire start?")).toBe("year");
  });

  it("classifies duration questions", () => {
    expect(classifyQuestion("How long is a day on Mercury?")).toBe("duration");
  });

  it("classifies place questions", () => {
    expect(classifyQuestion("Which country has the most deserts?")).toBe("place");
    expect(classifyQuestion("Which city is the most populated?")).toBe("place");
    expect(classifyQuestion("Which capital is the coldest?")).toBe("place");
  });

  it("classifies person questions", () => {
    expect(classifyQuestion("Who wrote Hamlet?")).toBe("person");
  });

  it("falls back to thing for anything else", () => {
    expect(classifyQuestion("What color is a flamingo?")).toBe("thing");
    expect(classifyQuestion("")).toBe("thing");
  });
});

describe("fakeFor", () => {
  it("returns a number near a magnitude for counts, from the question or a default", () => {
    expect(fakeFor("count", "How many hearts does an octopus have?", () => 0)).toBe("5");
    expect(fakeFor("count", "How many marbles are in the jar? 200", () => 0)).toBe("100");
    expect(fakeFor("count", "How many marbles are in the jar? 200", () => 0.99)).toBe("298");
  });

  it("returns a four-digit year", () => {
    expect(fakeFor("year", "What year was it?", () => 0)).toBe("1900");
    expect(fakeFor("year", "What year was it?", () => 0.99)).toBe("2028");
  });

  it("returns a unit-bearing duration from the documented pool", () => {
    expect(fakeFor("duration", "How long is it?", () => 0)).toBe(DURATION_POOL[0]);
    expect(fakeFor("duration", "How long is it?", () => 0.5)).toBe(DURATION_POOL[5]);
    expect(DURATION_POOL).toContain(fakeFor("duration", "How long is it?", () => 0.999));
  });

  it("returns a place, a name and a noun phrase from their pools", () => {
    expect(fakeFor("place", "Which city is the largest?", () => 0)).toBe(PLACE_POOL[0]);
    expect(fakeFor("place", "Which city is the largest?", () => 0.99)).toBe(
      PLACE_POOL[PLACE_POOL.length - 1],
    );
    expect(fakeFor("person", "Who?", () => 0)).toBe(PERSON_POOL[0]);
    expect(fakeFor("thing", "What?", () => 0)).toBe(THING_POOL[0]);
  });

  it("never returns empty text, even for a malformed rng", () => {
    expect(fakeFor("count", "What is a banana?", () => Number.NaN)).toBe("5");
    expect(fakeFor("place", "Which city?", () => Number.POSITIVE_INFINITY).length).toBeGreaterThan(
      0,
    );
  });

  it("excludes every recorded silly word from voting picks", () => {
    for (const word of SILLY_WORDS) expect(isJoke(word)).toBe(true);
  });

  it("stays within the answer limit for every kind", () => {
    for (const kind of ["count", "year", "duration", "place", "person", "thing"] as const) {
      const fake = fakeFor(kind, "How many hearts does an octopus have? 200", () => 0.5);
      expect(fake.length).toBeGreaterThan(0);
      expect(fake.length).toBeLessThanOrEqual(ANSWER_MAX_LENGTH);
    }
  });

  it("is deterministic for a seeded rng", () => {
    const makeRng = () => {
      let seed = 7;
      return () => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed / 2147483648;
      };
    };
    const a = makeRng();
    const b = makeRng();
    expect(fakeFor("count", "How many marbles are in the jar? 200", a)).toBe(
      fakeFor("count", "How many marbles are in the jar? 200", b),
    );
    expect(fakeFor("duration", "How long is it?", a)).toBe(
      fakeFor("duration", "How long is it?", b),
    );
    expect(fakeFor("year", "What year?", a)).toBe(fakeFor("year", "What year?", b));
    expect(fakeFor("place", "Which city?", a)).toBe(fakeFor("place", "Which city?", b));
  });
});

describe("optionScore", () => {
  it("returns zero for blank text", () => {
    expect(optionScore("count", "   ", 2)).toBe(0);
  });

  it("withholds the length bonus when there is no median", () => {
    expect(optionScore("count", "40", 0)).toBe(3);
  });

  it("matches a four-digit year for a year question", () => {
    expect(optionScore("year", "1969", 4)).toBeGreaterThan(optionScore("year", "banana", 4));
  });

  it("matches a unit-bearing duration for a duration question", () => {
    expect(optionScore("duration", "3 days", 5)).toBeGreaterThan(
      optionScore("duration", "sugar", 5),
    );
  });

  it("gives shape, length and non-joke points", () => {
    // numeric for a count question, close to the median length
    expect(optionScore("count", "40", 2)).toBeGreaterThan(
      optionScore("count", "a purple ladder", 2),
    );
  });

  it("treats a shapeless answer as worse than a numeric one for a count question", () => {
    expect(optionScore("count", "40", 2)).toBeGreaterThan(optionScore("count", "sugar", 2));
  });

  it("withholds the joke point for blacklisted silly words", () => {
    expect(isJoke("The moon")).toBe(true);
    expect(isJoke("a purple ladder")).toBe(true);
    expect(isJoke("Canberra")).toBe(false);
    expect(optionScore("thing", "The moon", 1)).toBeLessThan(
      optionScore("thing", "a blue umbrella", 16),
    );
  });
});

describe("bluffBot", () => {
  it("does nothing outside Writing and Voting", () => {
    const { room, clock } = setup();
    enter(room, "Lobby");
    enter(room, PHASE.Results);
    clock.flush();
    expect(room.sent).toEqual([]);
  });

  it("writes a plausible fake once after a think delay", () => {
    const { room, clock } = setup({ thinkMs: [100, 300] });
    room.state.promptText = "How many hearts does an octopus have?";
    room.state.players.set(ME, new PlayerSchema());
    enter(room, PHASE.Writing);
    expect(room.sent).toEqual([]);
    expect(clock.queue.map((entry) => entry.ms)).toEqual([100]);

    clock.flush();
    expect(room.sent).toEqual([
      { type: "ACTION", payload: { text: "5", type: ACTION.SUBMIT_FAKE } },
    ]);

    room.changed();
    expect(clock.queue).toHaveLength(0);
  });

  it("writes a fake even when it is not in the roster", () => {
    const { room, clock } = setup({ thinkMs: [100, 300] });
    room.state.promptText = "How many hearts does an octopus have?";
    enter(room, PHASE.Writing);
    clock.flush();
    expect(room.sent).toEqual([
      { type: "ACTION", payload: { text: "5", type: ACTION.SUBMIT_FAKE } },
    ]);
  });

  it("does not write when its fake is already in", () => {
    const { room, clock } = setup();
    room.state.promptText = "How many hearts does an octopus have?";
    room.state.progress.set(ME, true);
    enter(room, PHASE.Writing);
    clock.flush();
    expect(room.sent).toEqual([]);
  });

  it("votes with the option that best fits the question at high skill", () => {
    const { room, clock } = setup({ reactMs: [50, 200], skill: 1 });
    room.state.promptText = "How many hearts does an octopus have?";
    addChoice(room, "o1", "12");
    addChoice(room, "o2", "a purple ladder");
    addChoice(room, "o3", "sugar");
    addChoice(room, "o4", "42,000");
    enter(room, PHASE.Voting);

    clock.flush();
    expect(room.sent).toEqual([
      { type: "ACTION", payload: { optionId: "o4", type: ACTION.CAST_VOTE } },
    ]);
  });

  it("falls back to a random pick at zero skill", () => {
    const { room, clock } = setup({ reactMs: [50, 200], skill: 0, rng: () => 0.5 });
    room.state.promptText = "How many hearts does an octopus have?";
    addChoice(room, "o1", "12");
    addChoice(room, "o2", "a purple ladder");
    addChoice(room, "o3", "sugar");
    addChoice(room, "o4", "42,000");
    enter(room, PHASE.Voting);

    clock.flush();
    expect(room.sent).toEqual([
      { type: "ACTION", payload: { optionId: "o3", type: ACTION.CAST_VOTE } },
    ]);
  });

  it("never votes for its own option", () => {
    const { room, clock } = setup({ reactMs: [50, 200] });
    room.state.promptText = "Which city is the most populated?";
    addChoice(room, "own", "Paris");
    addChoice(room, "o1", "Lisbon");
    addChoice(room, "o2", "Nairobi");
    room.state.mine.set(ME, Object.assign(new PlayerPrivate(), { myOptionId: "own" }));
    enter(room, PHASE.Voting);

    clock.flush();
    const [vote] = room.sent;
    expect(vote?.payload).toMatchObject({ optionId: "o2", type: ACTION.CAST_VOTE });
  });

  it("still votes when its private view is missing", () => {
    const { room, clock } = setup({ reactMs: [50, 200] });
    addChoice(room, "o1", "Canberra");
    enter(room, PHASE.Voting);
    clock.flush();
    const [vote] = room.sent;
    expect(vote?.payload).toMatchObject({ optionId: "o1" });
  });

  it("skips the vote when the pick lands past the list", () => {
    const { room, clock } = setup({ reactMs: [50, 200], rng: () => 1 });
    addChoice(room, "o1", "Canberra");
    enter(room, PHASE.Voting);
    clock.flush();
    expect(room.sent).toEqual([]);
  });

  it("does not vote when its own option is the only choice", () => {
    const { room, clock } = setup({ reactMs: [50, 200] });
    addChoice(room, "own", "Canberra");
    room.state.mine.set(ME, Object.assign(new PlayerPrivate(), { myOptionId: "own" }));
    enter(room, PHASE.Voting);
    clock.flush();
    expect(room.sent).toEqual([]);
  });

  it("logs the outcome of a fake", async () => {
    const { room, clock, lines } = setup({ thinkMs: [100, 300] });
    room.state.promptText = "How many hearts does an octopus have?";
    enter(room, PHASE.Writing);
    clock.flush();
    await tick();
    expect(lines[0]).toBe('Bot 1 fakes -> {"ok":true}');
  });

  it("drops pending steps when the phase changes", () => {
    const { room, clock } = setup({ thinkMs: [100, 300] });
    room.state.promptText = "How many hearts does an octopus have?";
    enter(room, PHASE.Writing);
    expect(clock.queue).toHaveLength(1);
    enter(room, PHASE.Voting);
    clock.flush();
    expect(room.sent).toEqual([]);
  });

  it("exposes a kit with the room name, state class and strategy", () => {
    const kit = bluffKit();
    expect(kit.roomName).toBe(META.roomName);
    expect(kit.stateClass).toBe(BluffState);
    expect(kit.strategy).toBeInstanceOf(BluffBot);
  });
});
