import { describe, expect, it } from "vitest";
import { COPIED_MS, popSteps, pressGuard, shakeSteps } from "./feedback";

describe("pressGuard (one press at a time)", () => {
  it("refuses a second press while the first has not turned busy yet, and lets one through after the grace", () => {
    let t = 0;
    const g = pressGuard(800, () => t);
    expect(g.tryPress()).toBe(true);
    t = 100;
    expect(g.tryPress()).toBe(false);
    t = 801;
    expect(g.tryPress()).toBe(true);
  });

  it("stays locked while the work runs, however long, and opens when it ends", () => {
    let t = 0;
    const g = pressGuard(800, () => t);
    expect(g.tryPress()).toBe(true);
    g.busy(true);
    t = 60_000;
    expect(g.tryPress()).toBe(false);
    g.busy(false);
    expect(g.tryPress()).toBe(true);
  });

  it("a failed purchase (busy, then not) can be tried again at once", () => {
    let t = 0;
    const g = pressGuard(800, () => t);
    g.tryPress();
    g.busy(true);
    t = 50;
    g.busy(false);
    expect(g.tryPress()).toBe(true);
  });

  it("ignores busy changes that no press started", () => {
    let t = 0;
    const g = pressGuard(800, () => t);
    g.busy(true);
    g.busy(false);
    expect(g.tryPress()).toBe(true);
  });
});

describe("motion steps", () => {
  it("the error shake is short, ends where it started, and is gone with reduce motion", () => {
    const steps = shakeSteps(false);
    expect(steps.length).toBeGreaterThan(2);
    expect(steps.reduce((ms, s) => ms + s.ms, 0)).toBeLessThanOrEqual(320);
    expect(steps.at(-1)!.to).toBe(0);
    expect(Math.max(...steps.map((s) => Math.abs(s.to)))).toBeLessThanOrEqual(10);
    expect(shakeSteps(true)).toEqual([]);
  });

  it("the heart pop swells and settles back to its size, and is gone with reduce motion", () => {
    const steps = popSteps(false);
    expect(Math.max(...steps.map((s) => s.to))).toBeGreaterThan(1.1);
    expect(steps.at(-1)!.to).toBe(1);
    expect(popSteps(true)).toEqual([]);
  });

  it("Copied shows for about 1.5 s", () => {
    expect(COPIED_MS).toBe(1500);
  });
});
